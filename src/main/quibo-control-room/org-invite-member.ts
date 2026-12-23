import { z } from 'zod'
import { QUIBO_INVITE_HOURS, type QuiboInviteMemberResult } from '../../shared/quibo/invite-member'
import type { QuiboInviteMemberArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveOrg } from './control-room-service'
import { EngineClientError, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const MemberSchema = lazyZodSchema(() => z.object({ id: z.string() }))
const LoginSchema = lazyZodSchema(() => z.object({ login: z.string(), password: z.string() }))

// Why: after a timeout the engine may still have done the step, so only its own refusal is a "no".
const failure = (error: unknown): { ok: false; error?: string; unconfirmed?: true } =>
  error instanceof EngineClientError
    ? { ok: false, error: error.message }
    : { ok: false, unconfirmed: true }

/** Adds a member to the organisation's engine and makes a code that signs them in once. */
export async function inviteQuiboMember(
  { orgName, name, role, memberId: added }: QuiboInviteMemberArgs,
  userDataPath?: string
): Promise<QuiboInviteMemberResult> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { ok: false, error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  let memberId = added
  if (!memberId) {
    try {
      const args = [name, role]
      ;({ id: memberId } = await engineRpc(
        org.engineUrl,
        token,
        'members.add',
        MemberSchema,
        args,
        10_000
      ))
    } catch (error) {
      return failure(error)
    }
  }
  try {
    const { login, password } = await engineRpc(
      org.engineUrl,
      token,
      'members.createLogin',
      LoginSchema,
      // A second try replaces a code that was made but never arrived.
      [memberId, { inviteHours: QUIBO_INVITE_HOURS, ...(added ? { reset: true } : {}) }],
      10_000
    )
    return { ok: true, memberId, login, code: password }
  } catch (error) {
    return { ...failure(error), memberId }
  }
}
