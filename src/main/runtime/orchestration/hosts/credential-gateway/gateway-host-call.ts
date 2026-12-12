import { OrchestrationError } from '../../orchestration-error'

/** Calls one of a host's credential gateway methods. A host still on a build before the rename to
 *  credential gateway answers only its `relayClient.` name, which is tried next (kept one release). */
export async function callGatewayClient(
  name: 'csr' | 'certPut' | 'toolConfig',
  call: (method: string, legacy: boolean) => Promise<unknown>
): Promise<unknown> {
  try {
    return await call(`credentialGateway.${name}`, false)
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'method_not_found') {
      return call(`relayClient.${name}`, true)
    }
    throw error
  }
}
