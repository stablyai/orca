// The wire contract of every RPC method's params: the JSON Schema of what a sender may put on the wire.
import { importSpecifier, loadRpcRegistryBundle, REGISTRY_ENTRY } from './rpc-registry-bundle.mjs'

/** @returns {Promise<Record<string, object | null>>} method -> params JSON Schema (null: takes no params) */
export async function loadRpcParamsWireSchemas({ ref = null } = {}) {
  const { ALL_RPC_METHODS, z } = await loadRpcRegistryBundle(
    `export { ALL_RPC_METHODS } from ${importSpecifier(REGISTRY_ENTRY)}\nexport * as z from 'zod'`,
    { ref }
  )
  const schemas = {}
  for (const method of ALL_RPC_METHODS) {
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
  }
  return schemas
}
