// The wire contract of every RPC method's params: the JSON Schema of what a sender may put on the wire, plus the
// host's own parser for it, so findings can be checked against the code that will actually judge the request.
import { importSpecifier, loadRpcRegistryBundle, REGISTRY_ENTRY } from './rpc-registry-bundle.mjs'

/** The params contract of `methods` (registry declarations): their wire schemas and the host's parse verdict. */
export function rpcParamsContract(methods, z) {
  const schemas = {}
  const parsers = new Map()
  for (const method of methods) {
    // io:'input' describes what the host's parse admits; transforms and customs render as {} (any value).
    schemas[method.name] =
      method.params === null
        ? null
        : z.toJSONSchema(method.params, {
            io: 'input',
            unrepresentable: 'any',
            reused: 'inline',
            cycles: 'ref'
          })
    parsers.set(method.name, method.params)
  }
  // Mirrors parseRpcRequestParams: absent params parse as {}; a params-free method accepts anything.
  const accepts = (name, params) => {
    const schema = parsers.get(name)
    if (schema === null) {
      return { ok: true }
    }
    const result = schema.safeParse(structuredClone(params ?? {}))
    if (result.success) {
      return { ok: true }
    }
    const issue = result.error.issues[0]
    return { ok: false, issue: `${issue?.path?.join('.') || '(root)'}: ${issue?.message}` }
  }
  return { schemas, accepts }
}

export async function loadRpcParamsContract({ ref = null } = {}) {
  const { ALL_RPC_METHODS, z } = await loadRpcRegistryBundle(
    `export { ALL_RPC_METHODS } from ${importSpecifier(REGISTRY_ENTRY)}\nexport * as z from 'zod'`,
    { ref }
  )
  return rpcParamsContract(ALL_RPC_METHODS, z)
}
