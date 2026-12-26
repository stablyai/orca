// The agent emits the v1.0 wire; the vendor engine speaks v0.9. web_core matches the catalog by
// exact string, DEFAULT_CATALOG_COMPATIBILITY['1.0'] admits only '1.0' catalogs, and the v0.9
// wire's createSurface is strict-bare — components and dataModel ride their own updates.
import type { Envelope } from '@genui/a2ui-react-native'
import type { A2uiWireMessage } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-schemas'

// The two basic-catalog identities: the v1_0 URL the agent names, the v0_9 URL the vendor catalog carries.
const V1_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const V0_9_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v0_9/basic_catalog.json'

// The loose envelopes' index signatures keep a bare property access at unknown; this re-type reads the four kinds.
type WireEnvelopeKinds = {
  createSurface?: {
    surfaceId: string
    catalogId: string
    theme?: unknown
    sendDataModel?: boolean
    components?: unknown[]
    dataModel?: unknown
  }
  updateComponents?: { surfaceId: string; components: unknown[] }
  updateDataModel?: { surfaceId: string; path: string; value: unknown }
  deleteSurface?: { surfaceId: string }
}

// v1.0's loose {@path}/{@call} bindings become v0.9's strict {path}/{call} at any depth in the tree.
function rewriteBindings(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(rewriteBindings)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard above narrowed to a non-null object; wire values are plain records.
  const record = value as Record<string, unknown>
  if ('@path' in record) {
    return { path: rewriteBindings(record['@path']) }
  }
  if ('@call' in record) {
    const { '@call': call, ...rest } = record
    const rewritten: Record<string, unknown> = { call: rewriteBindings(call) }
    for (const [key, entry] of Object.entries(rest)) {
      rewritten[key] = rewriteBindings(entry)
    }
    return rewritten
  }
  const rewritten: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(record)) {
    rewritten[key] = rewriteBindings(entry)
  }
  return rewritten
}

/** One v1.0 envelope as the v0.9 wire: a bare createSurface plus the updates its payloads ride on. */
export function mobileA2uiEnvelopeShim(message: A2uiWireMessage): Envelope[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wire's index signatures keep property access at unknown; this re-types the four kinds the shim reads.
  const envelope = message as WireEnvelopeKinds
  if (envelope.createSurface !== undefined) {
    const create = envelope.createSurface
    const shimmed: Envelope[] = [
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: create.surfaceId,
          catalogId:
            create.catalogId === V1_BASIC_CATALOG_ID ? V0_9_BASIC_CATALOG_ID : create.catalogId,
          ...(create.theme !== undefined ? { theme: create.theme } : {}),
          ...(create.sendDataModel !== undefined ? { sendDataModel: create.sendDataModel } : {})
        }
      }
    ]
    if (create.components !== undefined && create.components.length > 0) {
      shimmed.push({
        version: 'v0.9',
        updateComponents: {
          surfaceId: create.surfaceId,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rewriteBindings' unknown return is the rewritten record the v0.9 components schema accepts.
          components: rewriteBindings(create.components) as Record<string, unknown>[]
        }
      })
    }
    if (create.dataModel !== undefined) {
      shimmed.push({
        version: 'v0.9',
        updateDataModel: { surfaceId: create.surfaceId, path: '/', value: create.dataModel }
      })
    }
    return shimmed
  }
  if (envelope.updateComponents !== undefined) {
    return [
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: envelope.updateComponents.surfaceId,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rewriteBindings' unknown return is the rewritten record the v0.9 components schema accepts.
          components: rewriteBindings(envelope.updateComponents.components) as Record<
            string,
            unknown
          >[]
        }
      }
    ]
  }
  if (envelope.updateDataModel !== undefined) {
    return [{ version: 'v0.9', updateDataModel: envelope.updateDataModel }]
  }
  if (envelope.deleteSurface !== undefined) {
    return [{ version: 'v0.9', deleteSurface: envelope.deleteSurface }]
  }
  return []
}
