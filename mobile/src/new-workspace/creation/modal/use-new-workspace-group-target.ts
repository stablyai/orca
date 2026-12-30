import type { DraftGroup } from '../../launcher/launcher-draft-project'
import type { SentPlace, WorkspaceSend } from '../../sent/sent-workspaces'
import { useMemo, useRef, useState } from 'react'
import {
  createdWorkspaceWarning,
  type CreatedWorkspaceWarning
} from '../../../host-new-worktree-session-route'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../../platform/haptics/haptics'
import {
  useHostProjectGroups,
  type HostProjectGroup
} from '../../../project-admission/use-host-project-groups'
import type { ProjectAdmissionHost } from '../../../project-admission/use-project-admission-hosts'
import { phoneNativeChatDefault } from '../../../session/agent-launch/phone-native-chat-default'
import { getNewWorkspaceRunTarget } from '../../source-selection/presentation/new-workspace-project-targets'
import { keepUnsentPrompt } from '../unsent-prompt'
import { createGroupWorkspace } from '../group-workspace-create'
import { AMBIGUOUS_RECONNECT_WAIT_MS } from '../replay-on-ambiguous-delivery'
import { NO_PROJECT_NEEDS_NEWER_HOST } from '../create-error-words'
import { isNoProject, noProjectGroup, startThreadWithoutProject } from '../thread-without-project'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { uncertainCreateMessage } from '../runtime/new-workspace-create-copy'

const NO_OPTIONS: NewWorkspaceGroupOption[] = []

/** A group row in the project picker. */
export type NewWorkspaceGroupOption = {
  id: string
  label: string
  detail: string
  group: HostProjectGroup
}

/** Whether the paired computer can start without a project; null where the form needs one. */
export type NoProjectOffer = { state: 'ready' | 'update'; host: ProjectAdmissionHost } | null

/** The picker's group rows and the picked one, which decides the form's computer before anything else. */
export function useNewWorkspaceGroupPick(args: {
  groupChoice: { picked: DraftGroup | null; setPicked: (group: DraftGroup | null) => void }
  hosts: readonly ProjectAdmissionHost[]
  active: boolean
  repos: readonly MobileWorkspaceRepo[]
  noProjectOffer: NoProjectOffer
}) {
  const t = useMobileTranslation()
  const groups = useHostProjectGroups(args.hosts, args.active)
  const { picked, setPicked } = args.groupChoice
  const pickedKey = picked?.key ?? null
  const { repos } = args
  // Counted once per listing, not per render: typing in the form re-renders it.
  const { active } = args
  const options = useMemo<NewWorkspaceGroupOption[]>(() => {
    // Hidden or no groups: no repo is visited.
    if (!active || groups.length === 0) {
      return NO_OPTIONS
    }
    const counts = new Map<string, number>()
    for (const repo of repos) {
      if (repo.projectGroupId) {
        const key = `${getRepoExecutionHostId(repo)}\n${repo.projectGroupId}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return groups.map((entry) => {
      const hostId = entry.host.executionHost ?? LOCAL_EXECUTION_HOST_ID
      const count = counts.get(`${hostId}\n${entry.group.id}`) ?? 0
      const projects =
        count === 1
          ? t('newWorkspace.groupProjects_one', 'Group · {{count}} project', { count })
          : t('newWorkspace.groupProjects_other', 'Group · {{count}} projects', { count })
      return {
        id: `group:${entry.key}`,
        label: entry.group.name,
        detail: entry.host.executionHost ? `${projects} · ${entry.host.label}` : projects,
        group: entry
      }
    })
  }, [active, groups, repos, t])
  const { noProjectOffer } = args
  const noProjectName = t('newWorkspace.launcher.noProject', 'No project')
  const noProject = useMemo(
    () => noProjectOffer && noProjectGroup(noProjectOffer.host, noProjectName),
    [noProjectName, noProjectOffer]
  )
  const withoutProject = isNoProject(picked)
  const needsUpdate = withoutProject && noProjectOffer?.state === 'update'
  const selected = withoutProject
    ? needsUpdate
      ? null
      : noProject
    : (groups.find((entry) => entry.key === pickedKey) ?? null)
  const pickedName = withoutProject ? noProjectName : (picked?.name ?? null)
  const pick = (group: HostProjectGroup) => setPicked({ key: group.key, name: group.group.name })
  return {
    options,
    /** The row for work that belongs to no project. */
    noProject: noProject && {
      id: `group:${noProject.key}`,
      label: noProjectName,
      detail:
        noProjectOffer?.state === 'update'
          ? t('newWorkspace.launcher.noProjectNeedsUpdate', 'Update Orca')
          : '',
      group: noProject
    },
    withoutProject,
    selected,
    selectedOptionId: withoutProject
      ? `group:${picked?.key}`
      : selected
        ? `group:${selected.key}`
        : null,
    /** The picked group's name while its computer has dropped out: the form holds it rather than fall back
     *  to the project picked before, so Create can't land somewhere the user didn't pick. */
    missingName: picked && !selected ? pickedName : null,
    missingNotice: needsUpdate ? NO_PROJECT_NEEDS_NEWER_HOST : null,
    /** The Project row's label while a group is picked, listed or not. */
    pickedName,
    pick,
    startWithoutProject:
      noProject && noProjectOffer?.state === 'ready' ? () => pick(noProject) : null,
    clear: () => setPicked(null)
  }
}

/** Where a group's workspace runs, named as the Run on row names a repo's. */
export function groupRunTarget(
  group: HostProjectGroup,
  t: Translate,
  hostPlatform: NodeJS.Platform | null,
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
) {
  return getNewWorkspaceRunTarget(
    {
      id: group.group.id,
      displayName: group.group.name,
      path: group.group.parentPath ?? '',
      ...(group.host.executionHost ? { executionHostId: group.host.executionHost } : {})
    },
    t,
    hostPlatform,
    hostLabelById
  )
}

/** Creates the picked group's folder workspace; never resent, since each create makes a new one. */
export function useGroupWorkspaceCreate(args: {
  group: HostProjectGroup | null
  name: string
  agent: TuiAgent | '__blank__'
  hostId: string | undefined
  prompt: string
  sessionOptions?: Readonly<Record<string, string>>
  /** The group computer's settings, as it sent them. */
  hostSettings: unknown
  settleDraft: (promptSent: boolean) => Promise<string | undefined>
  setError: (error: string) => void
  onCreated: (
    worktreeId: string,
    name: string,
    warning?: CreatedWorkspaceWarning,
    executionHost?: ExecutionHostId
  ) => void
  onClose: () => void
  send?: (withPrompt: boolean, place: SentPlace) => WorkspaceSend
}) {
  const inFlight = useRef(false)
  const [creating, setCreating] = useState(false)
  async function create(): Promise<void> {
    const { group } = args
    if (!group || inFlight.current) {
      return
    }
    inFlight.current = true
    setCreating(true)
    args.setError('')
    try {
      const nativeChatDefault = await phoneNativeChatDefault(args.hostSettings)
      const takesPrompt = args.agent !== '__blank__'
      const sent = args.send?.(takesPrompt, {
        project: group.group.name,
        executionHost: group.host.executionHost,
        computer: group.host.executionHost && group.host.label
      })
      const launch = {
        client: group.host.client,
        agent: args.agent === '__blank__' ? null : args.agent,
        prompt: args.prompt.trim(),
        sessionOptions: args.sessionOptions
      }
      const result = isNoProject(group)
        ? await startThreadWithoutProject({
            ...launch,
            hostId: args.hostId,
            hostSettings: args.hostSettings,
            // Without a sent card the launcher stays busy until this finishes.
            reconnectWaitMs: sent ? undefined : AMBIGUOUS_RECONNECT_WAIT_MS
          })
        : await createGroupWorkspace({
            ...launch,
            projectGroupId: group.group.id,
            name: args.name.trim(),
            nativeChatDefault
          })
      if ('error' in result) {
        // A lost reply may have made it: another create would be a second workspace.
        const said = result.uncertain ? uncertainCreateMessage(false) : result.error
        if (sent) {
          await sent.finish({ failed: said, uncertain: result.uncertain === true })
          return
        }
        triggerError()
        args.setError(said)
        return
      }
      const { promptNotSent, promptUnconfirmed, ...made } = result
      const kept = promptNotSent
        ? await keepUnsentPrompt(args.hostId, made, args.prompt)
        : { started: made, handedOver: !promptUnconfirmed }
      const created = kept.started
      if (sent) {
        await sent.finish({
          created: {
            worktreeId: created.worktreeId,
            name: created.name,
            warning: created.warning
          },
          restore: takesPrompt && !kept.handedOver ? 'prompt' : undefined
        })
        return
      }
      triggerSuccess()
      const draftWarning = await args.settleDraft(kept.handedOver && takesPrompt)
      if (draftWarning) {
        created.warning = [created.warning, draftWarning].filter(Boolean).join(' ')
      }
      args.onClose()
      args.onCreated(
        created.worktreeId,
        created.name,
        createdWorkspaceWarning(created.warning),
        group.host.executionHost
      )
    } finally {
      inFlight.current = false
      setCreating(false)
    }
  }
  return { creating, create }
}
