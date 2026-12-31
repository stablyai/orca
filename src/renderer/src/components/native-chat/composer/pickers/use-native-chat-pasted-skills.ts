import { useMemo, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isNativeChatCommandPosition } from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { nativeChatPickerCommands } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import type { NativeChatAgentProfile } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import type {
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import { nativeChatPickerItemsByToken } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type {
  NativeChatPickerItem,
  NativeChatPickerSkill
} from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { isWrittenSkillFile } from '../../../../../../shared/native-chat/input/composer/native-chat-pasted-skill-tokens'
import { skillDirectoryName } from '../../../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import type { DiscoveredSkill } from '../../../../../../shared/skills/discovery/skills'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import type { NativeChatSkillDiscovery, NativeChatSkillsRead } from './use-native-chat-skills'
import { SKILL_LIST_WAIT_MS, type NativeChatSkillListWait } from './use-native-chat-skill-insertion'

// Past the longest a host's skill scan may take before it counts as failed.
const SLOW_SKILL_LIST_WAIT_MS = 20_000

/** The one skill the chat lists as `token`; null when it can never be one, undefined while the list
 *  cannot say. A `suffix` is the file written after it, which must be the skill's own. */
export type FindPastedSkill = (
  token: string,
  suffix: string,
  leading: boolean
) => NativeChatPickerSkill | null | undefined

/** What a paste asks the chat's skill list. */
export type NativeChatPastedSkills = {
  prefix: () => '/' | '$'
  /** The list as it is now. */
  read: () => FindPastedSkill
  /** Runs `attempt` as the list is read, never under an IME, until it returns true, or `onGivenUp`
   *  once the read is over without that. The returned function stops it. */
  whenRead: (attempt: () => boolean, onGivenUp: () => void) => () => void
  /** Pills a paste put in, by their token and offset in the draft. */
  placed: (pills: readonly { token: string; at: number }[]) => void
}

export function useNativeChatPastedSkills(args: {
  agent: AgentType
  profile: NativeChatAgentProfile | null
  agentCommands: readonly SlashCommandSuggestion[]
  sessionSkills: readonly NativeChatSessionSkill[] | undefined
  commandAvailable?: (name: string) => boolean
  discovery: NativeChatSkillDiscovery
  skillsChecking: boolean
  isComposing: () => boolean
  textareaRef: RefObject<NativeChatComposerInput | null>
  setSkillOrigin: (origin: string) => void
  waitForList: NativeChatSkillListWait
}): NativeChatPastedSkills {
  const { agent, profile, agentCommands, sessionSkills, commandAvailable, discovery } = args
  const prefix = useLatestHandler(() => profile?.skillPrefix ?? '/')
  const reading = useLatestHandler(
    () =>
      args.skillsChecking ||
      (profile !== null && discovery.status !== 'ready' && discovery.status !== 'error')
  )
  const read = useLatestHandler((): FindPastedSkill => {
    // Not the menu's list: that is empty while the menu is closed, whatever the chat has read.
    const scan = discovery.lastRead()
    const scanned = scan !== undefined || !reading()
    const skills = scan?.skills ?? []
    const commands = nativeChatPickerCommands(agent, agentCommands, skills)
    const list = (leading: boolean) =>
      nativeChatPickerItemsByToken({
        leading,
        agentCommands: commands,
        profile,
        skills,
        sessionSkills,
        commandAvailable
      })
    let atStart: ReturnType<typeof list> | undefined
    let inside: ReturnType<typeof list> | undefined
    return (token, suffix, leading) => {
      const items = leading ? (atStart ??= list(true)) : (inside ??= list(false))
      const listed =
        items.get(token) ??
        // Pi and OMP run `/skill:<name>` only; copied from elsewhere it is the bare `/<name>`.
        items.get(`${token[0]}${profile?.skillNamePrefix ?? ''}${token.slice(1)}`)
      if (!listed) {
        return undefined
      }
      const command = listed.find((item) => item.kind === 'command')
      if (command) {
        const reported = commands.find(({ name }) => name === command.name)
        // Claude's own first turn, or for agents that report skills as commands a scan, tells which.
        return reported?.kindUnspecified || (!scanned && profile?.keepsScannedSkills)
          ? undefined
          : null
      }
      return onlySkill(listed, suffix, scan) ?? (suffix && !scanned ? undefined : null)
    }
  })
  const composing = useLatestHandler(args.isComposing)
  const placed = useLatestHandler<Parameters<NativeChatPastedSkills['placed']>, void>((pills) => {
    const draft = args.textareaRef.current?.value ?? ''
    const command = pills.find(({ at }) => isNativeChatCommandPosition(draft, at))
    if (command) {
      args.setSkillOrigin(command.token)
    }
  })
  const { waitForList } = args
  return useMemo(
    () => ({
      prefix,
      read,
      placed,
      whenRead: (attempt, onGivenUp) => {
        const settled = (): boolean => !composing() && attempt()
        const settledOrGivenUp = (last: boolean): boolean => {
          if (settled()) {
            return true
          }
          if (last) {
            onGivenUp()
          }
          return last
        }
        let stop: () => void = waitForList((last) => {
          if (!last || !(reading() || composing())) {
            return settledOrGivenUp(last)
          }
          if (!settled()) {
            stop = waitForList(settledOrGivenUp, SLOW_SKILL_LIST_WAIT_MS)
          }
          return true
        }, SKILL_LIST_WAIT_MS)
        return () => stop()
      }
    }),
    [composing, placed, prefix, read, reading, waitForList]
  )
}

function onlySkill(
  listed: readonly NativeChatPickerItem[],
  suffix: string,
  scan: NativeChatSkillsRead | undefined
): NativeChatPickerSkill | null {
  const skills = listed.filter(
    (item): item is NativeChatPickerSkill => item.kind === 'skill' && !item.unavailableReason
  )
  const named = suffix
    ? skills.filter((skill) =>
        skillFiles(skill, scan?.skills ?? []).some((file) =>
          isWrittenSkillFile(suffix, file, scan?.home)
        )
      )
    : skills
  return named.length === 1 ? named[0] : null
}

/** Every path to the files a listed skill stands for, the folders that link to them included. */
function skillFiles(
  { path, sources }: NativeChatPickerSkill,
  scanned: readonly DiscoveredSkill[]
): string[] {
  const files = path ? [path] : sources.map(({ skillFilePath }) => skillFilePath)
  return [
    ...files,
    ...scanned.map(scannedFiles).filter((links) => links.some((file) => files.includes(file)))
  ].flat()
}

function scannedFiles(skill: DiscoveredSkill): string[] {
  const folder = skillDirectoryName(skill)
  const links =
    skill.skillFolders ?? (skill.rootPaths ?? []).map((rootPath) => ({ rootPath, name: folder }))
  return [skill.skillFilePath, ...links.map(({ rootPath, name }) => `${rootPath}/${name}/SKILL.md`)]
}
