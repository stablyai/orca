import {
  QuiboOrgMembersSchema,
  QuiboOrgWorkflowsSchema
} from '../../shared/quibo/control-room-schemas'
import type { QuiboOrgDirectory } from '../../shared/quibo/control-room-types'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { engineConnect, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

/** The people and workflows the organisation's engine already lists, and who the saved token is. */
export async function getQuiboOrgDirectory(
  orgName: string,
  userDataPath?: string
): Promise<QuiboOrgDirectory> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { status: 'unavailable', error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { status: 'unavailable', error: 'This organisation engine is not connected yet.' }
  }
  try {
    const { engineUrl } = org
    // Why null: an engine may refuse one list to this token and still answer the other.
    const [{ actor }, members, workflows] = await Promise.all([
      engineConnect(engineUrl, token),
      engineRpc(engineUrl, token, 'members.list', QuiboOrgMembersSchema).catch(() => null),
      engineRpc(engineUrl, token, 'workflows.list', QuiboOrgWorkflowsSchema).catch(() => null)
    ])
    return {
      status: 'ready',
      identity: actor
        ? {
            name: members?.find(({ id }) => id === actor.memberId)?.name ?? null,
            kind: actor.kind ?? null,
            role: actor.role ?? null
          }
        : null,
      members,
      workflows
    }
  } catch (error) {
    return { status: 'unavailable', error: friendlyEngineError(error) }
  }
}
