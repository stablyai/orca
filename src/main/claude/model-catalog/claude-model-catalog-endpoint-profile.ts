/** The endpoint profile a Claude listing runs on: the env the CLI is launched with. The models it
 *  offers come from `endpoint-profile-model-catalog-probe.ts`, like every agent's on a profile. */
export type ClaudeCatalogEndpointProfile = { id: string; env: Record<string, string> }
