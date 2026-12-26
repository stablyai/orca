import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getTerminalFileContext } from '@/components/terminal-pane/host-files/terminal-file-path-mapping'
import { terminalFileSourceHost } from '@/components/terminal-pane/links/files/terminal-worktree-path-link'
import {
  getConnectionExecutionHostId,
  isUnresolvedOwnerHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { NativeChatFileOpener } from '../actions/use-native-chat-file-link-click'

export function visibleFilePath(path: string): ReactNode {
  const parts: ReactNode[] = []
  let start = 0
  for (const match of path.matchAll(/[\p{Cf}\p{Cc}]/gu)) {
    const value = match[0].codePointAt(0)
    if (value === undefined) {
      continue
    }
    const codePoint = `U+${value.toString(16).toUpperCase().padStart(4, '0')}`
    parts.push(
      path.slice(start, match.index),
      <span key={match.index} className="rounded-sm bg-muted px-1 font-semibold">
        {codePoint}
      </span>
    )
    start = match.index + match[0].length
  }
  return start === 0 ? path : [...parts, path.slice(start)]
}

export function FileDestinationBody({
  opener,
  filePath
}: {
  opener: NativeChatFileOpener
  filePath: string
}) {
  const { worktreeId, worktreePath, runtimeEnvironmentId } = opener
  const t = useTranslate()
  // The host label can change when a share changes owners without an app store update.
  useSharedBotHosts()
  const host = useAppStoreFields(
    [
      ...EXECUTION_HOST_LABEL_FIELDS,
      'repos',
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'projectGroups',
      'restoredRuntimeHostIdByWorkspaceSessionKey',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'runtimeEnvironmentCatalogHydrated',
      'removedRuntimeEnvironmentIds'
    ],
    (state) => {
      const context = getTerminalFileContext(worktreeId, worktreePath, runtimeEnvironmentId)
      const id =
        terminalFileSourceHost(state, context) ?? getConnectionExecutionHostId(context.connectionId)
      return context.sourceHostResolved && !isUnresolvedOwnerHostId(id)
        ? selectExecutionHostDisplayLabel(state, id, { sshEnvironmentId: runtimeEnvironmentId, t })
        : null
    }
  )
  return (
    <div className="flex flex-col gap-1.5">
      {host ? <span className="text-xs text-muted-foreground">{host}</span> : null}
      <code dir="ltr" className="text-xs whitespace-break-spaces [overflow-wrap:anywhere]">
        {visibleFilePath(filePath)}
      </code>
    </div>
  )
}
