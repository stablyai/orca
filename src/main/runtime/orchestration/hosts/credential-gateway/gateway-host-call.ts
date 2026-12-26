/** Calls one of a host's credential gateway methods. */
export function callGatewayClient(
  name: 'csr' | 'certPut' | 'toolConfig',
  call: (method: string) => Promise<unknown>
): Promise<unknown> {
  return call(`credentialGateway.${name}`)
}
