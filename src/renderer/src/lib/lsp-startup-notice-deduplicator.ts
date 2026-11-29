import { editorBufferPathKey } from '@/store/slices/editor/buffers/editor-buffer-identity'

export type LspStartupNoticeScope = {
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
}

export function lspStartupNoticeScopeKey(scope: LspStartupNoticeScope): string {
  return [
    editorBufferPathKey(scope.worktreePath, false),
    scope.languageId,
    scope.connectionId ?? 'local',
    scope.runtimeEnvironmentId ?? 'default'
  ].join('\0')
}

/** Suppress repeated toasts for the same (scope, reason) until retry or server success. */
export class LspStartupNoticeDeduplicator {
  private readonly lastReasonByScope = new Map<string, string>()
  private readonly toastIdByScope = new Map<string, string>()
  private mintedToastCount = 0

  shouldNotify(scope: LspStartupNoticeScope, reason: string): boolean {
    const key = lspStartupNoticeScopeKey(scope)
    // Equinox names a new timestamped log per launch; it must not make the same failure look new.
    const stableReason = reason.replace(/(configuration[\\/])\d+/g, '$1')
    if (this.lastReasonByScope.get(key) === stableReason) {
      return false
    }
    this.lastReasonByScope.set(key, stableReason)
    return true
  }

  clear(scope: LspStartupNoticeScope): void {
    this.lastReasonByScope.delete(lspStartupNoticeScopeKey(scope))
  }

  /** One id per scope while its toast is up, so a new reason replaces it instead of stacking. */
  toastIdFor(scope: LspStartupNoticeScope): string {
    const key = lspStartupNoticeScopeKey(scope)
    const id = this.toastIdByScope.get(key) ?? `lsp-startup-failure-${++this.mintedToastCount}`
    this.toastIdByScope.set(key, id)
    return id
  }

  /** Detaches the scope's toast id so the caller can dismiss a notice that stopped being true. */
  takeToastId(scope: LspStartupNoticeScope): string | undefined {
    const key = lspStartupNoticeScopeKey(scope)
    const id = this.toastIdByScope.get(key)
    this.toastIdByScope.delete(key)
    return id
  }

  /** Call on dismissal: sonner swallows a toast that reuses an id still animating out. */
  releaseToast(scope: LspStartupNoticeScope, id: string): void {
    const key = lspStartupNoticeScopeKey(scope)
    // A late callback from an old toast must not detach its replacement.
    if (this.toastIdByScope.get(key) === id) {
      this.toastIdByScope.delete(key)
    }
  }
}

export const lspStartupNoticeDeduplicator = new LspStartupNoticeDeduplicator()
