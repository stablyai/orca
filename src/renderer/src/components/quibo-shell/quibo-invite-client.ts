import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  QuiboInviteMemberResultSchema,
  type QuiboInviteMemberResult,
  type QuiboInviteRole
} from '../../../../shared/quibo/invite-member'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

// Two engine calls of up to 10 s each.
const WRITE_TIMEOUT = { timeoutMs: 25_000 }

export async function inviteQuiboMemberRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; name: string; role: QuiboInviteRole; memberId?: string }
): Promise<QuiboInviteMemberResult | { ok: false; needsUpdate: true }> {
  try {
    return QuiboInviteMemberResultSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.inviteMember', args, WRITE_TIMEOUT)
    )
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { ok: false, needsUpdate: true }
      : { ok: false, unconfirmed: true }
  }
}
