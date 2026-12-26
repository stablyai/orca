export function orderInstalledAgents<T>(
  agents: T[],
  order: readonly string[] | undefined,
  id: (agent: T) => string
): T[] {
  if (!order?.length) {
    return agents
  }
  const rank = new Map(order.map((agent, index) => [agent, index]))
  return agents.toSorted(
    (a, b) => (rank.get(id(a)) ?? order.length) - (rank.get(id(b)) ?? order.length)
  )
}
