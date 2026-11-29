// Labels a bot's automation runs carry, and which of its home files a turn's edits wrote.

import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  cleanBotMemoryLabel as clean,
  withBotMemoryLink as withLink
} from '../../shared/bots/bot-memory-source'
import {
  getRuntimePathBasename,
  isWindowsAbsolutePathLike
} from '../../shared/file-access/cross-platform-path'
import { AUTOMATION_EVENT_SOURCE_NAMES } from '../automations/automation-event-prompt'
import { editFilesFromToolPair } from '../../shared/native-chat/tools/native-chat-edit-normalize'
import { resolveBotHostPath } from './bot-home-containment'

/** An automation run's label, as its message carries it: the event that started it, else itself. */
export function automationRunMemoryLabel(
  automationName: string,
  event?: Pick<AutomationRunEvent, 'source' | 'place' | 'actor' | 'url'>
): string {
  if (!event) {
    return clean(`Automation ${automationName}`)
  }
  const where = `${AUTOMATION_EVENT_SOURCE_NAMES[event.source]}${event.place ? ` ${event.place}` : ''}`
  return withLink(clean(event.actor ? `${where}, ${event.actor}` : where), event.url)
}

/** Files a landed edit changed; reads, commands and failed edits change none. */
function editedPaths(body: AgentJournalItemBody): string[] {
  if (body.kind === 'diff') {
    return body.paths ?? [body.path]
  }
  if (body.kind !== 'tool-call') {
    return []
  }
  const files = editFilesFromToolPair({
    name: body.name,
    input: body.input,
    state: body.state,
    ...(body.output ? { result: { output: body.output.head } } : {})
  })
  return (files ?? []).flatMap((file) => (file.oldPath ? [file.path, file.oldPath] : [file.path]))
}

async function canonicalBotHostPath(
  anchorPath: string,
  basePath: string,
  targetPath = ''
): Promise<string> {
  const win = isWindowsAbsolutePathLike(anchorPath)
  const pathImpl = win ? win32 : posix
  const resolved = targetPath ? pathImpl.resolve(basePath, targetPath) : pathImpl.resolve(basePath)
  if (!win || process.platform === 'win32') {
    const suffix: string[] = []
    let probe = resolved
    for (;;) {
      try {
        const canonicalAncestor = await realpath(probe)
        const canonical =
          suffix.length > 0 ? pathImpl.join(canonicalAncestor, ...suffix) : canonicalAncestor
        return resolveBotHostPath(anchorPath, canonical)
      } catch {
        const parent = pathImpl.dirname(probe)
        if (parent === probe) {
          break
        }
        suffix.unshift(pathImpl.basename(probe))
        probe = parent
      }
    }
  }
  return resolveBotHostPath(anchorPath, basePath, targetPath)
}

/** Whether an edit in the bot's own turn changed this home file. */
export async function writesHomeFile(
  body: AgentJournalItemBody,
  name: 'SOUL.md' | 'MEMORY.md',
  homeFolder?: string,
  launchDirectory?: string
): Promise<boolean> {
  const paths = editedPaths(body)
  if (paths.length === 0) {
    return false
  }
  if (!homeFolder) {
    return paths.some((path) => getRuntimePathBasename(path) === name)
  }
  const base = launchDirectory ?? homeFolder
  const directTarget = resolveBotHostPath(homeFolder, homeFolder, name)
  const symlinkCandidates: string[] = []
  for (const path of paths) {
    const directResolved = resolveBotHostPath(homeFolder, base, path)
    if (directResolved === directTarget) {
      return true
    }
    if (getRuntimePathBasename(path) === name || getRuntimePathBasename(directResolved) === name) {
      symlinkCandidates.push(path)
    }
  }
  if (symlinkCandidates.length === 0) {
    return false
  }
  const target = await canonicalBotHostPath(homeFolder, homeFolder, name)
  for (const candidate of symlinkCandidates) {
    if ((await canonicalBotHostPath(homeFolder, base, candidate)) === target) {
      return true
    }
  }
  return false
}

export async function turnWroteHomeFile(
  since: number | null,
  turn: readonly { body: AgentJournalItemBody }[],
  name: 'SOUL.md' | 'MEMORY.md',
  homeFolder: string,
  launchDirectory?: string
): Promise<boolean> {
  if (since === null) {
    return false
  }
  for (const item of turn) {
    if (await writesHomeFile(item.body, name, homeFolder, launchDirectory)) {
      return true
    }
  }
  return false
}
