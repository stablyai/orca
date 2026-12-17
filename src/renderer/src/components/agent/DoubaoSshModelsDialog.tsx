import { useEffect, useState } from 'react'
import { List } from 'lucide-react'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { AgentCatalogStatus } from './AgentCatalogStatus'
import { agentLaunchSetupCatalogState } from './agent-launch-setup-option-rows'
import { agentPickerCatalogFailure } from './agent-picker-catalog-jobs'
import { readAgentPickerCliModelCatalog } from './agent-launch-picker-cli-model-catalog'
import { agentLaunchRecoveryMessage } from '@/lib/agent-session/launch/failure/agent-launch-failure'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import {
  resolveWorktreeModelDiscoveryRuntime,
  type WorktreeModelDiscoveryState
} from '../native-chat/session/options/catalog/native-chat-session-option-discovery'

const SSH_WORKSPACE_STATE_KEYS = [...workspaceOwnerKeys, 'floatingWorkspacePath'] as const

function sshWorkspace(
  state: WorktreeModelDiscoveryState,
  worktree: Worktree
): RuntimeGitContext | null {
  if (!state.settings || !isTuiAgentEnabled('doubao', state.settings.disabledTuiAgents)) {
    return null
  }
  const hostId = worktree.runtimeOwnerEnvironmentId
    ? toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
    : worktree.hostId
  const copy = hostId ? { hostId, path: worktree.path } : undefined
  const context = resolveWorktreeModelDiscoveryRuntime(state, worktree.id, copy)
  return context?.connectionId ? context : null
}

export function DoubaoSshModelsMenuItem({
  worktree,
  onOpen
}: {
  worktree: Worktree
  onOpen: (context: RuntimeGitContext) => void
}) {
  const t = useTranslate()
  const available = useAppStoreFields(SSH_WORKSPACE_STATE_KEYS, (state) =>
    Boolean(sshWorkspace(state, worktree))
  )
  if (!available) {
    return null
  }
  return (
    <DropdownMenuItem
      onSelect={() => {
        const context = sshWorkspace(useAppStore.getState(), worktree)
        if (context) {
          onOpen(context)
        }
      }}
    >
      <List className="size-3.5" />
      {t('agentPicker.doubaoSshModels.action', 'View Doubao models…')}
    </DropdownMenuItem>
  )
}

type Listing = Pick<AgentPickerEntry, 'catalogRead' | 'catalog'>
const pending: Listing = { catalogRead: 'pending', catalog: { origin: 'unknown' } }

export function DoubaoSshModelsDialog({
  workspace,
  onClose
}: {
  workspace: RuntimeGitContext
  onClose: () => void
}) {
  const t = useTranslate()
  const [attempt, setAttempt] = useState(0)
  const [listing, setListing] = useState<Listing>(pending)
  useEffect(() => {
    const controller = new AbortController()
    void readAgentPickerCliModelCatalog('doubao', workspace, controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) {
          setListing({ catalogRead: 'settled', catalog })
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          const failure = agentPickerCatalogFailure(error)
          setListing({
            catalogRead: failure === 'unsupported' ? failure : 'failed',
            catalog: { origin: 'unknown' }
          })
        }
      }
    )
    return () => controller.abort()
  }, [workspace, attempt])
  const models = listing.catalog.origin === 'unknown' ? [] : listing.catalog.models
  const { catalogMessage, catalogRetryable } = agentLaunchSetupCatalogState(
    { ...listing, label: getAgentLabel('doubao') },
    models,
    undefined,
    'terminal',
    t
  )
  return (
    <Dialog
      modal={false}
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent size="list" scrollable showCloseButton>
        <DialogHeader>
          <DialogTitle>
            {t('agentPicker.doubaoSshModels.title', 'Doubao models on this SSH host')}
          </DialogTitle>
          <DialogDescription>
            <code className="break-all font-mono">{workspace.worktreePath}</code>
          </DialogDescription>
        </DialogHeader>
        {catalogMessage && (
          <AgentCatalogStatus
            message={
              listing.catalogRead === 'unsupported'
                ? agentLaunchRecoveryMessage('updateServer')
                : catalogMessage
            }
            onRetry={
              catalogRetryable
                ? () => {
                    setListing(pending)
                    setAttempt((value) => value + 1)
                  }
                : undefined
            }
          />
        )}
        {models.length > 0 && (
          <ul className="divide-y divide-border">
            {models.map((model) => (
              <li key={model.id} className="py-2">
                <div className="break-words text-sm">{model.label}</div>
                <code className="break-all text-xs text-muted-foreground">{model.id}</code>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
