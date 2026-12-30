import { isPlainRecord } from '#shared/validation/plain-record'

export const DEFAULT_SPACE_ID = 'default'
export const MAX_SPACE_NAME_LENGTH = 60

export type Space = {
  id: string
  name: string
  emoji?: string
  /** Empty for the default Space, which lists whatever no other Space holds. */
  projectIds: readonly string[]
}

/** The default Space is always first; a layout with only that one means Spaces are off. */
export type SpaceLayout = { spaces: readonly Space[] }

export const EMPTY_SPACE_LAYOUT: SpaceLayout = {
  spaces: [{ id: DEFAULT_SPACE_ID, name: '', projectIds: [] }]
}

export const hasSpaces = (layout: SpaceLayout): boolean => layout.spaces.length > 1

/** Throws on a damaged value, so a save can set it aside instead of dropping it. */
export function readSpaceLayout(raw: string | null): SpaceLayout {
  if (raw === null) {
    return EMPTY_SPACE_LAYOUT
  }
  const value: unknown = JSON.parse(raw)
  if (!isPlainRecord(value) || !Array.isArray(value.spaces)) {
    throw new Error('Unreadable Spaces layout')
  }
  const spaces = value.spaces.map((entry: unknown): Space => {
    if (
      !isPlainRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.name !== 'string' ||
      !Array.isArray(entry.projectIds)
    ) {
      throw new Error('Unreadable Space')
    }
    return {
      id: entry.id,
      name: entry.name,
      ...(typeof entry.emoji === 'string' && entry.emoji ? { emoji: entry.emoji } : {}),
      projectIds: entry.projectIds.filter((id): id is string => typeof id === 'string')
    }
  })
  if (spaces[0]?.id !== DEFAULT_SPACE_ID) {
    throw new Error('Missing default Space')
  }
  return { spaces }
}

export const spaceIdOfProject = (layout: SpaceLayout, projectId: string): string =>
  layout.spaces.find((space) => space.projectIds.includes(projectId))?.id ?? DEFAULT_SPACE_ID

export function moveProjects(
  layout: SpaceLayout,
  projectIds: readonly string[],
  spaceId: string
): SpaceLayout {
  if (!layout.spaces.some((space) => space.id === spaceId)) {
    return layout
  }
  const moving = new Set(projectIds)
  return {
    spaces: layout.spaces.map((space) => {
      const kept = space.projectIds.filter((id) => !moving.has(id))
      const joins = space.id === spaceId && spaceId !== DEFAULT_SPACE_ID
      return { ...space, projectIds: joins ? [...kept, ...moving] : kept }
    })
  }
}

/** Adds the Space, or renames the one with this id. */
export function putSpace(
  layout: SpaceLayout,
  { id, name, emoji }: Pick<Space, 'id' | 'name' | 'emoji'>
): SpaceLayout {
  const named = {
    id,
    name: name.trim().slice(0, MAX_SPACE_NAME_LENGTH),
    ...(emoji ? { emoji } : {})
  }
  return layout.spaces.some((space) => space.id === id)
    ? {
        spaces: layout.spaces.map((space) =>
          space.id === id ? { ...named, projectIds: space.projectIds } : space
        )
      }
    : { spaces: [...layout.spaces, { ...named, projectIds: [] }] }
}

export const removeSpace = (layout: SpaceLayout, id: string): SpaceLayout =>
  id === DEFAULT_SPACE_ID ? layout : { spaces: layout.spaces.filter((space) => space.id !== id) }
