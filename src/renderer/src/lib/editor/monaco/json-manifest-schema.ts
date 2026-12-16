import {
  matchCatalogSchemaUrl,
  matchesSchemaStorePattern,
  type JsonSchemaCatalog
} from './json-schema-catalog'

export type ManifestSchemas = {
  fallback: string | undefined
  extension?: string
  webApp?: string
  homeAssistant?: string | null
}

export function manifestSchemas(catalog: JsonSchemaCatalog, path: string): ManifestSchemas {
  const matches = new Map<string, string>()
  const fallback = matchCatalogSchemaUrl(catalog, path, matches) ?? undefined
  return {
    fallback,
    extension: matches.get('WebExtensions'),
    webApp: matches.get('Web App Manifest'),
    // The core schema forbids custom versions and requires home-assistant.io documentation.
    homeAssistant: matchesSchemaStorePattern(path, 'custom_components/*/manifest.json')
      ? null
      : matches.get('Home Assistant Integration Manifest')
  }
}

export type ManifestDocument = {
  root?: {
    type: string
    properties: { keyNode: { value: string }; valueNode?: { type: string } }[]
  }
}

/** Use the worker's parsed top-level keys so editing one manifest never restarts other files' diagnostics. */
export function selectManifestSchema(
  schemas: ManifestSchemas | undefined,
  { root }: ManifestDocument
): string | undefined {
  if (!schemas || root?.type !== 'object') {
    return schemas?.fallback
  }
  const has = (key: string, type?: string): boolean =>
    root.properties.some(
      ({ keyNode, valueNode }) => keyNode.value === key && (!type || valueNode?.type === type)
    )
  if (has('sap.app') || has('sap.ui') || has('engines')) {
    return schemas.fallback
  }
  if (has('manifest_version', 'number')) {
    return schemas.extension ?? schemas.fallback
  }
  if (has('domain', 'string')) {
    return schemas.homeAssistant === null ? undefined : (schemas.homeAssistant ?? schemas.fallback)
  }
  if (has('start_url', 'string') && (has('short_name') || has('display'))) {
    return schemas.webApp ?? schemas.fallback
  }
  return schemas.fallback
}
