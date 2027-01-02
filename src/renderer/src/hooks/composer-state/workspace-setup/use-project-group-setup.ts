import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { GroupHookCheckResult } from '#shared/project/groups/project-group-hooks'
import type {
  RepoHookSettings,
  SetupAgentStartupPolicy
} from '#shared/workspace-setup/orca-yaml-hook-types'
import { getSetupConfig } from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { setupChangedError } from '../submission/quick-creation-request'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { useFolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
import { deriveWorkspaceSetupState } from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { buildSetupAgentStartupHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'

/** What a host last said about a group's setup; `context` names the group and host. */
type Inspection = { context: string; result: GroupHookCheckResult }

/** The newest startup-policy save of each context, while it runs. */
type PolicySaves = Map<string, Promise<boolean>>

/** The setup command and run policy, as text to compare. */
function setupKeyOf(
  hookSettings: RepoHookSettings | undefined,
  hooks: GroupHookCheckResult['hooks']
): string {
  return JSON.stringify([
    getSetupConfig({ hookSettings }, hooks)?.command.replaceAll('\r\n', '\n'),
    hookSettings?.setupRunPolicy ?? 'run-by-default'
  ])
}

/** Waits for the newest save, also one started meanwhile. False once one failed or another group is selected. */
async function latestPolicySaveDone(
  saves: PolicySaves,
  context: string | null,
  selectedContext: RefObject<string | null>
): Promise<boolean> {
  if (!context || selectedContext.current !== context) {
    return false
  }
  let pending = saves.get(context)
  while (pending) {
    if (!(await pending) || selectedContext.current !== context) {
      return false
    }
    if (saves.get(context) === pending) {
      break
    }
    pending = saves.get(context)
  }
  return selectedContext.current === context
}

/** Saves after the save before it. A failed one shows what the host has now, unless a newer choice stands. */
function queuePolicySave({
  saves,
  context,
  selectedContext,
  hostId,
  groupId,
  policy,
  shown,
  setInspection,
  onFailed
}: {
  saves: PolicySaves
  context: string
  selectedContext: RefObject<string | null>
  hostId: ExecutionHostId
  groupId: string
  policy: SetupAgentStartupPolicy
  /** The settings shown since the click; anything else shown by then stays. */
  shown: RepoHookSettings
  setInspection: Dispatch<SetStateAction<Inspection | null>>
  onFailed: () => void
}): void {
  const previous = saves.get(context)
  const promise: Promise<boolean> = Promise.resolve(previous)
    .then(async () => {
      const saved = await useAppStore
        .getState()
        .updateProjectGroup(groupId, { setupAgentStartupPolicy: policy }, { hostId })
        .catch(() => false)
      if (!saved) {
        const latest = await checkRuntimeGroupHooks(hostId, groupId, {
          background: true
        }).catch(() => null)
        if (saves.get(context) === promise && selectedContext.current === context) {
          setInspection((current) =>
            current?.context === context && current.result.hookSettings === shown
              ? latest && !latest.unavailable
                ? { context, result: latest }
                : null
              : current
          )
        }
        onFailed()
      }
      return saved
    })
    .finally(() => {
      if (saves.get(context) === promise) {
        saves.delete(context)
      }
    })
  saves.set(context, promise)
}

export function useProjectGroupSetup(
  group: ProjectGroup | null | undefined,
  /** Stands until the user chooses. */
  initialDecision?: 'run' | 'skip',
  inspect = true
) {
  const t = useTranslate()
  const owner = group ? projectGroupHookOwner(group) : null
  const support = useFolderSetupSupport(owner, PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY)
  const context = owner?.id ?? null
  const selectedContext = useRef(context)
  useEffect(() => {
    selectedContext.current = context
    return () => {
      selectedContext.current = null
    }
  }, [context])
  const policySaves = useRef(new Map<string, Promise<boolean>>())
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [choice, setChoice] = useState<{ context: string; decision: 'run' | 'skip' | null } | null>(
    null
  )
  const groupId = group?.id
  const hostId = group ? getRepoExecutionHostId(group) : null
  // Changes with every save of the group, here or elsewhere, so the inspection is read again.
  const storedSettings = group?.hookSettings
  useEffect(() => {
    if (!inspect || !context || !groupId || !hostId || support !== 'supported') {
      return
    }
    let cancelled = false
    void checkRuntimeGroupHooks(hostId, groupId, { background: true })
      .then((result) => {
        if (!cancelled && !result.unavailable) {
          // Answers during a startup policy save may be older than the choice; its end brings a new one.
          const saving = policySaves.current.has(context)
          setInspection((shown) =>
            saving && shown?.context === context ? shown : { context, result }
          )
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [context, groupId, hostId, support, inspect, storedSettings])
  const ready = inspection?.context === context
  const inspectedGroup =
    group && ready ? { ...group, hookSettings: inspection.result.hookSettings } : group
  const inspectedOwner = inspectedGroup ? projectGroupHookOwner(inspectedGroup) : null
  const config =
    inspectedOwner && support === 'supported'
      ? getSetupConfig(inspectedOwner, ready ? inspection.result.hooks : null)
      : null
  const decision = choice?.context === context ? choice.decision : (initialDecision ?? null)
  const derived = deriveWorkspaceSetupState(
    inspectedGroup ?? undefined,
    config,
    decision,
    support !== 'unsupported',
    support === 'pending' || !ready
  )
  const setDecision: Dispatch<SetStateAction<'run' | 'skip' | null>> = (next) => {
    if (context) {
      setChoice((current) => ({
        context,
        decision:
          typeof next === 'function'
            ? next(current?.context === context ? current.decision : null)
            : next
      }))
    }
  }
  return {
    ...derived,
    support,
    /** Throws when the group's saved script or run policy is no longer the one this render shows. */
    assertSetupUnchanged: (saved: RepoHookSettings | undefined, stoppedForChoice = false): void => {
      // That stop already named this group; the warning would blame the one selected since.
      if (stoppedForChoice && selectedContext.current !== context) {
        return
      }
      const hooks = inspection?.result.hooks ?? null
      if (ready && setupKeyOf(saved, hooks) !== setupKeyOf(inspectedGroup?.hookSettings, hooks)) {
        throw setupChangedError()
      }
    },
    commitHooks: (result: GroupHookCheckResult) => {
      if (!context) {
        return
      }
      // Only the answer of another group selected by now stays; one left from before must not block this.
      const selected = selectedContext.current
      setInspection((stored) =>
        selected !== context && stored?.context === selected ? stored : { context, result }
      )
    },
    decision,
    setDecision,
    waitForStartupPolicySave: () =>
      latestPolicySaveDone(policySaves.current, context, selectedContext),
    startupPolicy: inspectedGroup?.hookSettings?.setupAgentStartupPolicy ?? 'start-immediately',
    setStartupPolicy: (policy: SetupAgentStartupPolicy) => {
      if (group && hostId && context && ready) {
        const hookSettings = buildSetupAgentStartupHookSettings(
          inspectedGroup?.hookSettings,
          policy
        )
        setInspection((current) =>
          current?.context === context
            ? { ...current, result: { ...current.result, hookSettings } }
            : current
        )
        queuePolicySave({
          saves: policySaves.current,
          context,
          selectedContext,
          hostId,
          groupId: group.id,
          policy,
          shown: hookSettings,
          setInspection,
          onFailed: () =>
            toast.error(
              t(
                'auto.hooks.useComposerState.setupAgentStartupPolicySaveFailed',
                'Failed to save setup startup behavior.'
              )
            )
        })
      }
    }
  }
}
