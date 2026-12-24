const EAGER_SECTION_IDS = new Set(['general'])

export function deriveNeededSectionIds(args: {
  navSectionIds: string[]
  mountedSectionIds: Set<string>
  activeSectionIds: readonly string[]
  pendingSectionId: string | null
  query: string
  visibleSectionIds: Set<string>
}): Set<string> {
  const hasSearchQuery = args.query.trim() !== ''
  const next = hasSearchQuery ? new Set<string>() : new Set(args.mountedSectionIds)
  if (!hasSearchQuery) {
    for (const sectionId of args.navSectionIds) {
      if (EAGER_SECTION_IDS.has(sectionId)) {
        next.add(sectionId)
      }
    }
  }
  for (const sectionId of args.activeSectionIds) {
    if (!hasSearchQuery || args.visibleSectionIds.has(sectionId)) {
      next.add(sectionId)
    }
  }
  if (args.pendingSectionId) {
    next.add(args.pendingSectionId)
  }
  return next
}

export function getInitialMountedSectionIds(): Set<string> {
  return new Set(EAGER_SECTION_IDS)
}
