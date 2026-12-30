// Durable prompt delivery stores pending prompts in node:sqlite; hosts without it cannot advertise the capability.
declare const __ORCA_BUN_AOT__: boolean | undefined

let cachedSupport: boolean | undefined

export function supportsDurableTerminalPromptDelivery(): boolean {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return true
  }
  if (cachedSupport !== undefined) {
    return cachedSupport
  }
  if (typeof process.getBuiltinModule !== 'function') {
    cachedSupport = false
    return false
  }
  try {
    cachedSupport = process.getBuiltinModule('node:sqlite') !== undefined
  } catch {
    cachedSupport = false
  }
  return cachedSupport
}
