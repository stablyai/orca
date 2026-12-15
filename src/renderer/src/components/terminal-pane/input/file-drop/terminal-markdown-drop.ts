import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { captureEditorFileDropContext } from '@/components/editor/file-drop/editor-file-drop-ownership'
import { captureEditorFileDropOpen } from '@/components/editor/file-drop/editor-dropped-file-open'
import type {
  ClassifiedMarkdownDropFile,
  EditorFileDropIneligibleFallback
} from '@/components/editor/file-drop/editor-file-drop-routing'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { basename } from '@/lib/path'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { EditorFileDropContext } from '@/components/editor/file-drop/editor-file-drop-ownership'
import type { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'

type TerminalDropOwner = NonNullable<ReturnType<typeof captureTerminalDropTransportOwner>>
const hostsWithUnsupportedWorkspacePreviewProbe = new Set<string>()

export function isTerminalMarkdownDropPath(path: string): boolean {
  return basename(path).toLowerCase().endsWith('.md')
}

function sourceStampMatchesContext(
  source: WorkspaceFileDragSource,
  context: EditorFileDropContext
): boolean {
  const sourceHost = parseExecutionHostId(source.executionHostId)
  const sourceRuntimeEnvironmentId =
    source.runtimeEnvironmentId ??
    (sourceHost?.kind === 'runtime' ? sourceHost.environmentId : null)
  return (
    Boolean(sourceHost) &&
    (sourceHost?.kind === 'runtime' ? 'local' : source.executionHostId) ===
      context.fileContext.expectedExecutionHostId &&
    sourceRuntimeEnvironmentId === runtimeTargetEnvironmentId(context.fileContext.target)
  )
}

function sourceContextMatchesDestination(
  sourceContext: EditorFileDropContext,
  owner: TerminalDropOwner
): boolean {
  const { fileContext } = sourceContext
  const expectedSshTargetId = 'expectedSshTargetId' in owner ? owner.expectedSshTargetId : undefined
  const expectedSshConnectionGeneration =
    'expectedSshConnectionGeneration' in owner ? owner.expectedSshConnectionGeneration : undefined
  return (
    fileContext.expectedExecutionHostId === owner.expectedExecutionHostId &&
    runtimeTargetEnvironmentId(fileContext.target) === owner.runtimeEnvironmentId &&
    fileContext.expectedSshTargetId === expectedSshTargetId &&
    fileContext.expectedSshConnectionGeneration === expectedSshConnectionGeneration
  )
}

function isNativeLocalOwner(owner: TerminalDropOwner | null): boolean {
  return Boolean(
    owner &&
    owner.runtimeEnvironmentId === null &&
    owner.expectedExecutionHostId === 'local' &&
    (!('connectionId' in owner) || !owner.connectionId) &&
    (!('expectedSshTargetId' in owner) || !owner.expectedSshTargetId)
  )
}

function sourceContextIsCurrent(context: EditorFileDropContext): boolean {
  try {
    context.assertCurrent?.()
    return true
  } catch {
    return false
  }
}

function sourceRouteIsCurrent(
  source: WorkspaceFileDragSource | null | undefined,
  sourceContext: EditorFileDropContext | null,
  canClassifySource: boolean
): boolean {
  return (
    source === undefined ||
    Boolean(source && sourceContext && canClassifySource && sourceContextIsCurrent(sourceContext))
  )
}

export function captureTerminalMarkdownDrop({
  worktreeId,
  source,
  owner,
  isPaneCurrent
}: {
  readonly worktreeId: string
  /** Undefined means an OS drop; null means an internal drop with no trusted source stamp. */
  readonly source?: WorkspaceFileDragSource | null
  readonly owner: ReturnType<typeof captureTerminalDropTransportOwner>
  readonly isPaneCurrent: () => boolean
}) {
  const isFloatingTerminal = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
  const sourceContext =
    source && !isFloatingTerminal ? captureEditorFileDropContext(source.workspaceId, true) : null
  const destinationContext =
    source || isFloatingTerminal ? null : captureEditorFileDropContext(worktreeId, true)
  const sourceWorkspaceMatchesDestination = Boolean(
    source &&
    source.workspaceId === worktreeId &&
    sourceContext?.fileContext.worktreeId === worktreeId
  )
  const destinationWorkspaceMatches = Boolean(
    destinationContext?.fileContext.worktreeId === worktreeId
  )
  const canClassifySource = Boolean(
    source &&
    sourceWorkspaceMatchesDestination &&
    sourceContext?.worktreePath &&
    owner &&
    sourceStampMatchesContext(source, sourceContext) &&
    sourceContextMatchesDestination(sourceContext, owner)
  )
  const isCurrent = () => {
    if (!isPaneCurrent()) {
      return false
    }
    if (sourceContext && !sourceContextIsCurrent(sourceContext)) {
      return false
    }
    if (
      source &&
      sourceWorkspaceMatchesDestination &&
      sourceContext &&
      owner &&
      (!sourceStampMatchesContext(source, sourceContext) ||
        !sourceContextMatchesDestination(sourceContext, owner))
    ) {
      return false
    }
    if (source && canClassifySource && !sourceRouteIsCurrent(source, sourceContext, true)) {
      return false
    }
    if (!source && destinationContext && !sourceContextIsCurrent(destinationContext)) {
      return false
    }
    try {
      owner?.assertCurrent()
      return true
    } catch (error) {
      toast.error(terminalFileDropErrorMessage(error, 'drop'))
      return false
    }
  }
  const open =
    owner &&
    (source
      ? Boolean(sourceContext && canClassifySource)
      : Boolean(destinationContext && destinationWorkspaceMatches && isNativeLocalOwner(owner))) &&
    captureEditorFileDropOpen(
      {
        worktreeId,
        markdownPreview: {
          runtimeEnvironmentId: owner.runtimeEnvironmentId,
          expectedExecutionHostId: owner.expectedExecutionHostId,
          expectedSshConnectionGeneration:
            'expectedSshConnectionGeneration' in owner
              ? owner.expectedSshConnectionGeneration
              : undefined,
          isCurrent
        }
      },
      source ?? undefined,
      source ? (sourceContext ?? undefined) : undefined
    )
  const statContext: RuntimeFileOperationArgs | undefined =
    sourceContext?.fileContext ?? destinationContext?.fileContext

  return async (paths: string[], fallbackPaths: string[] = paths) => {
    const cancelled = () => ({
      isCurrent: () => false,
      fallbackPaths: [],
      terminalPaths: [],
      openPreview: async () => undefined
    })
    const terminalFallback = () => ({
      isCurrent,
      fallbackPaths: [...fallbackPaths],
      terminalPaths: [...fallbackPaths],
      openPreview: async () => undefined
    })

    if (!isCurrent()) {
      return cancelled()
    }
    if (isFloatingTerminal) {
      return terminalFallback()
    }
    if (
      (source && !sourceWorkspaceMatchesDestination) ||
      (!source && (!destinationWorkspaceMatches || !isNativeLocalOwner(owner)))
    ) {
      return isCurrent() ? terminalFallback() : cancelled()
    }
    if (paths.length !== 1) {
      return isCurrent() ? terminalFallback() : cancelled()
    }
    if (paths.some((path) => !isTerminalMarkdownDropPath(path))) {
      return isCurrent() ? terminalFallback() : cancelled()
    }

    const preclassifiedMarkdownFiles: ClassifiedMarkdownDropFile[] = []
    for (const path of paths) {
      if (!isCurrent()) {
        return cancelled()
      }
      try {
        if (!statContext?.worktreeId || !statContext.worktreePath) {
          return isCurrent() ? terminalFallback() : cancelled()
        }
        const stat = await statUserOpenedPath(statContext, path, {
          requireWorkspaceContainment: true
        })
        if (!isCurrent()) {
          return cancelled()
        }
        if (stat.workspaceProofStatus === 'stale') {
          return cancelled()
        }
        if (stat.isDirectory || stat.isFile === false || stat.isInsideWorkspace === false) {
          return terminalFallback()
        }
        if (stat.isFile !== true || stat.isInsideWorkspace !== true) {
          if (
            stat.workspaceProofStatus === undefined ||
            stat.workspaceProofStatus === 'unsupported'
          ) {
            const hostKey = `${owner?.expectedExecutionHostId ?? 'unknown'}:${owner?.runtimeEnvironmentId ?? ''}`
            if (!hostsWithUnsupportedWorkspacePreviewProbe.has(hostKey)) {
              hostsWithUnsupportedWorkspacePreviewProbe.add(hostKey)
              toast.error(
                translate(
                  'auto.components.terminal.pane.terminal.drop.workspace_preview_requires_update',
                  'Update the workspace host to preview Markdown files dropped on the terminal.'
                )
              )
            }
          }
          return terminalFallback()
        }
        preclassifiedMarkdownFiles.push({
          filePath: path,
          escapesWorktree: stat.escapesWorktree,
          isInsideWorkspace: stat.isInsideWorkspace
        })
      } catch (error) {
        if (!isCurrent()) {
          return cancelled()
        }
        toast.error(terminalFileDropErrorMessage(error, 'drop'))
        return terminalFallback()
      }
    }

    if (!isCurrent()) {
      return cancelled()
    }
    if (!open) {
      return terminalFallback()
    }

    return {
      isCurrent,
      fallbackPaths: [...fallbackPaths],
      terminalPaths: [],
      openPreview: async () => {
        if (!isCurrent()) {
          return
        }
        let fallback: EditorFileDropIneligibleFallback | undefined
        let previewAccepted = false
        try {
          await open([...paths], {
            ...(source !== undefined ? { preclassifiedMarkdownFiles } : {}),
            onAccepted: () => {
              previewAccepted = true
            },
            onIneligible: (result) => {
              fallback =
                result ??
                ({
                  kind: 'source-paths',
                  paths: [...paths],
                  isCurrent
                } satisfies EditorFileDropIneligibleFallback)
            }
          })
        } catch (error) {
          toast.error(terminalFileDropErrorMessage(error, 'drop'))
          return previewAccepted ? 'preview-accepted' : 'preview-refused'
        }
        const result = fallback ?? (previewAccepted ? 'preview-accepted' : 'preview-refused')
        if (result === 'preview-refused') {
          toast.error(
            translate(
              'auto.components.terminal.pane.terminal.drop.preview_refused',
              'Could not open Markdown preview.'
            )
          )
        }
        return result
      }
    }
  }
}
