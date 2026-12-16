import type { WorkspaceCleanupPreview } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type {
  DecidedCleanupWorkspace,
  resolveWorkspaceCleanupPreviewInput
} from './workspace-cleanup-enabled-rules'
type PreviewInput = ReturnType<typeof resolveWorkspaceCleanupPreviewInput>
export class WorkspaceCleanupPreviews {
  private readonly pending = new Map<string, Promise<WorkspaceCleanupPreview>>()
  constructor(
    private readonly evaluate: (
      input: PreviewInput,
      now: number
    ) => Promise<DecidedCleanupWorkspace[]>
  ) {}
  get(input: PreviewInput): Promise<WorkspaceCleanupPreview> {
    const key = JSON.stringify(input)
    const shared = this.pending.get(key)
    if (shared) {
      return shared
    }
    const evaluation = this.read(input)
    this.pending.set(key, evaluation)
    void evaluation
      .catch(() => undefined)
      .finally(() => {
        if (this.pending.get(key) === evaluation) {
          this.pending.delete(key)
        }
      })
    return evaluation
  }
  private async read(input: PreviewInput): Promise<WorkspaceCleanupPreview> {
    const evaluatedAt = Date.now()
    const decided = await this.evaluate(input, evaluatedAt)
    return {
      evaluatedAt,
      rows: decided.map(({ workspace, ref, evaluation }) => ({
        ...ref,
        ...(workspace.folderSiblings.length > 1
          ? { folderKey: workspace.localFolderKey ?? workspace.folderSiblings[0] }
          : {}),
        evaluation
      }))
    }
  }
}
