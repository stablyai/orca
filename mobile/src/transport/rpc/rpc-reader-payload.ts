// Preserve native property-read exceptions on null/undefined.
export function rpcPayloadMember(raw: unknown, key: string): unknown {
  const boxed: Record<string, unknown> | null | undefined = raw == null ? raw : Object(raw)
  return boxed![key]
}
