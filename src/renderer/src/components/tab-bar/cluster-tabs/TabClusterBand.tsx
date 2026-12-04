/** The colored strip along an expanded member's top edge; the active underline stays at the bottom. */
export function TabClusterBand({ color }: { color: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-tab-cluster-band=""
      className="pointer-events-none absolute inset-x-0 top-0 h-0.5"
      style={{ backgroundColor: color }}
    />
  )
}
