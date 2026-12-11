/** Extra record ids a replayed TRAE turn can be adopted under. */
export function traeAdoptedRecordIds(
  messageIds: readonly string[],
  providerSessionId: string,
  turn: string
): string[] {
  return [
    ...messageIds.flatMap((id) => [
      `${providerSessionId}:${turn}:${id}`,
      `${turn}:${id}`,
      `${providerSessionId}:${id}`
    ]),
    `turn-lifecycle:${providerSessionId}:${turn}`,
    `turn-lifecycle:${turn}`
  ]
}
