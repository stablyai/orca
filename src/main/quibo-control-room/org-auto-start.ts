import { z } from 'zod'
import type { QuiboAutoStart } from '../../shared/quibo/auto-start'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { EngineClientError, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const EngineAutoStartSchema = lazyZodSchema(() => z.object({ enabled: z.boolean() }))

async function callAutoStart(
  orgName: string,
  method: 'autoStart.get' | 'autoStart.set',
  args: unknown[],
  userDataPath?: string
): Promise<QuiboAutoStart> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { status: 'unavailable', error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { status: 'unavailable', error: 'This organisation engine is not connected yet.' }
  }
  try {
    const { enabled } = await engineRpc(org.engineUrl, token, method, EngineAutoStartSchema, args)
    return { status: 'ready', enabled }
  } catch (error) {
    // Nothing is asked for by id, so only the call itself can be missing.
    return error instanceof EngineClientError && error.code === 'not-found'
      ? { status: 'needs-update', part: 'engine' }
      : { status: 'unavailable', error: friendlyEngineError(error) }
  }
}

export const getQuiboAutoStart = (
  orgName: string,
  userDataPath?: string
): Promise<QuiboAutoStart> => callAutoStart(orgName, 'autoStart.get', [], userDataPath)

/** Answers with the value the engine saved. */
export const setQuiboAutoStart = (
  orgName: string,
  enabled: boolean,
  userDataPath?: string
): Promise<QuiboAutoStart> => callAutoStart(orgName, 'autoStart.set', [enabled], userDataPath)
