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
    properties: { keyNode: { value: string } }[]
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
  // An unfinished or mistyped value should get this format's errors, not another format's.
  const has = (key: string): boolean => root.properties.some(({ keyNode }) => keyNode.value === key)
  if (has('sap.app') || has('sap.ui') || has('engines')) {
    return schemas.fallback
  }
  if (has('manifest_version')) {
    return schemas.extension ?? schemas.fallback
  }
  if (has('domain')) {
    return schemas.homeAssistant === null ? undefined : (schemas.homeAssistant ?? schemas.fallback)
  }
  if (has('start_url') && (has('short_name') || has('display'))) {
    return schemas.webApp ?? schemas.fallback
  }
  return schemas.fallback
}
