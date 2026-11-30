import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type {
  CodexSessionHandoverRequest,
  CodexSessionHandoverResult
} from '../../protocol/daemon-codex-handover'
import type { DaemonSessionOwnerResolution } from './daemon-session-owner-resolution'

export async function handoverResolvedCodexSession(
  request: CodexSessionHandoverRequest,
  resolve: () => Promise<DaemonSessionOwnerResolution<IPtyProvider> | { kind: 'replaced' }>
): Promise<CodexSessionHandoverResult> {
  const owner = await resolve()
  return owner.kind === 'owner' && owner.provider.handoverIdleCodex
    ? owner.provider.handoverIdleCodex(request)
    : { kind: 'blocked', reason: 'unknown' }
}
