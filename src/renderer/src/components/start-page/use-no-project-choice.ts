import { useEffect, useMemo, useReducer } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { projectlessThreadHostId } from '@/components/sidebar/threads/projectless-thread-host'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerAgentRows } from '@/hooks/composer-state/card-projection/composer-agent-rows-target'
import {
  type ComposerHostPairing,
  readComposerHostPairing,
  useComposerHostPairing
} from '@/lib/workspace/creation/composer-host-pairing'
import {
  buildNoProjectHostOptions,
  canHostWithoutProject,
  resolveNoProjectHostId
} from '@/lib/workspace/creation/no-project-host-options'
import {
  getProjectHostSetupSelectionKey,
  type ProjectHostSetupOption
} from '@/lib/workspace/creation/project-host-setup-options'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '#shared/execution-host/execution-host-registry-entry'
import type { ComposerModalData } from '../new-workspace/composer/composer-modal-data'

const NO_OPTIONS: ProjectHostSetupOption[] = []

function pickHost(hostId: ExecutionHostId | null, pairing?: ComposerHostPairing) {
  if (!hostId) {
    return null
  }
  const { revision, installationId } = readComposerHostPairing(hostId)
  return { hostId, pairing: pairing ?? { revision, installationId } }
}

/** The form without a project: whether that was chosen, the host it runs on, and that host's agents. */
export function useNoProjectChoice({
  onStartPage,
  lacksProject,
  hosts,
  onChooseWorkspaceHost,
  inProject,
  startsWorkspace,
  resumed,
  defaultToChat,
  startInChat
}: {
  /** Only the start page can start a thread without one; the dialog still needs one to create. */
  onStartPage: boolean
  /** The form has no project to take its host from. */
  lacksProject: boolean
  hosts: readonly ExecutionHostRegistryEntry[]
  onChooseWorkspaceHost?: () => void
  /** The page was opened from a project, or for one. */
  inProject: boolean
  startsWorkspace: boolean
  resumed: ComposerModalData['resumed']
  defaultToChat: boolean
  startInChat: boolean
}) {
  const t = useTranslate()
  const isWebClient = isWebClientLocation()
  const defaultHostId = useAppStoreFieldsWhen(
    onStartPage || lacksProject,
    workspaceOwnerKeys,
    projectlessThreadHostId,
    null
  )
  // A new thread's folder opens in the main window.
  const available = onStartPage && !isWebClient && isMainWindow()
  const canStartThread = available && !inProject && !startsWorkspace
  // A project arriving after the page opens must not move a thread already being written.
  const defaultChatHost = useMemo(
    () =>
      available && defaultHostId
        ? resolveNoProjectHostId(hosts, null, defaultHostId, { startsThread: true, isWebClient })
        : null,
    [available, defaultHostId, hosts, isWebClient]
  )
  type Choice = { picked: boolean | undefined; pickedHost: ReturnType<typeof pickHost> }
  const [{ picked, pickedHost }, updateChoice] = useReducer(
    (state: Choice, change: Partial<Choice>) => ({ ...state, ...change }),
    null,
    (): Choice => {
      const picked =
        resumed?.projectless ??
        (startInChat || (defaultToChat && defaultChatHost) ? true : undefined)
      const initial = resumed
        ? resumed.projectlessHostId &&
          resolveNoProjectHostId(hosts, resumed.projectlessHostId, defaultHostId, {
            startsThread: picked === true,
            isWebClient
          })
        : picked
          ? defaultChatHost
          : null
      return { picked, pickedHost: pickHost(initial ?? null, resumed?.projectlessPairing) }
    }
  )
  const selected = onStartPage && !isWebClient && picked === true
  const active = selected || lacksProject
  const rules = useMemo(() => ({ startsThread: selected, isWebClient }), [selected, isWebClient])
  useEffect(() => {
    if (
      !resumed &&
      !pickedHost &&
      defaultChatHost &&
      (picked === true || (picked === undefined && defaultToChat))
    ) {
      updateChoice({ picked: true, pickedHost: pickHost(defaultChatHost) })
    }
  }, [picked, pickedHost, resumed, defaultToChat, defaultChatHost])
  const pickedHostId = pickedHost?.hostId ?? null
  const hostId = useMemo(
    () => (active ? resolveNoProjectHostId(hosts, pickedHostId, defaultHostId, rules) : null),
    [active, defaultHostId, hosts, pickedHostId, rules]
  )
  // A draft from before the host picker must not adopt a different computer's default.
  const needsHost = selected && !pickedHost
  const draftHostId = needsHost ? null : (hostId ?? pickedHostId)
  const pairing = useComposerHostPairing(draftHostId, pickedHost?.pairing)
  // Adopt the first known pairing after catalog hydration and follow proven rotations.
  useEffect(() => {
    if (pickedHost && draftHostId && pairing.updated && pairing.observed) {
      updateChoice({ pickedHost: { hostId: draftHostId, pairing: pairing.observed } })
    }
  }, [draftHostId, pairing.observed, pairing.updated, pickedHost])
  const hostOptions = useMemo(
    () => (active ? buildNoProjectHostOptions(hosts, hostId, rules, t) : NO_OPTIONS),
    [active, hostId, hosts, rules, t]
  )
  const agentRows = useMemo<ComposerAgentRows | null>(() => {
    const host = hostId && parseRoutableExecutionHostId(hostId)
    if (!host) {
      return null
    }
    const environmentId = host.kind === 'runtime' ? host.environmentId : null
    return {
      target: {
        workspace: {
          // Without a thread to start, the form is still for a project's workspace.
          kind: selected ? 'folder' : 'git-worktree',
          runtimeEnvironmentId: environmentId,
          executionHostId: host.id
        }
      },
      detectionTarget:
        host.kind === 'runtime'
          ? { kind: 'runtime', environmentId: host.environmentId }
          : host.kind === 'ssh'
            ? { kind: 'ssh', connectionId: host.targetId }
            : { kind: 'local' }
    }
  }, [hostId, selected])
  const currentHost = hostOptions.find((option) => option.hostId === hostId)
  const blockedReason =
    selected && !available
      ? t(
          'threads.host',
          'Threads without a project are unavailable on this host. Start in an open workspace instead.'
        )
      : needsHost
        ? t('startPage.chooseDraftHost', 'Choose a host for this draft before sending.')
        : selected && currentHost?.kind === 'needs-setup'
          ? currentHost.detail
          : selected && pairing.pending
            ? t('threads.hostPending', 'Wait for Orca to verify this host, then try again.')
            : selected && !pairing.matches
              ? t('startPage.hostChanged', 'This host changed. Choose a host again before sending.')
              : null
  const preferredProjectHostId =
    pickedHost && currentHost?.kind === 'ready' && pairing.matches ? hostId : null
  // Quick tabs need a thread folder even when the form is set to create a workspace.
  const threadHostId =
    selected || (active && pickedHost)
      ? !blockedReason &&
        preferredProjectHostId &&
        canHostWithoutProject(preferredProjectHostId, { startsThread: true, isWebClient })
        ? preferredProjectHostId
        : null
      : defaultChatHost
  return {
    offered: available || selected,
    hasChoice: picked !== undefined,
    defaultChatHost,
    threadHostId,
    selected,
    blockedReason,
    hostId,
    preferredProjectHostId,
    draftHostId,
    projectlessPairing: pairing.matches ? pairing.observed : pickedHost?.pairing,
    active,
    choose: (next: boolean) => {
      updateChoice({
        picked: next,
        pickedHost:
          next && !pickedHostId && !resumed?.projectless ? pickHost(defaultChatHost) : pickedHost
      })
    },
    agentRows,
    /** The Run on field while there is no project; null once a project brings its own hosts. */
    runOn: hostId
      ? {
          options: hostOptions,
          hostId,
          needsChoice: needsHost || (!selected && canStartThread),
          onChange: (key: string): void => {
            const option = hostOptions.find(
              (candidate) => getProjectHostSetupSelectionKey(candidate) === key
            )
            if (option?.kind === 'ready') {
              const start =
                canStartThread &&
                canHostWithoutProject(option.hostId, { startsThread: true, isWebClient })
              if (!start && !selected && lacksProject) {
                onChooseWorkspaceHost?.()
              }
              updateChoice({ picked: start ? true : picked, pickedHost: pickHost(option.hostId) })
            }
          }
        }
      : null
  }
}

export type NoProjectChoice = ReturnType<typeof useNoProjectChoice>
