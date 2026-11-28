import type { AvatarKeyframedAnimation, AvatarPackCatalogIndex } from './avatar-pack-types'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isAvatarPackCatalogIndex(value: unknown): value is AvatarPackCatalogIndex {
  return isRecord(value)
}

function isTrack(value: unknown): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.times) &&
    Array.isArray(value.values) &&
    value.times.length === value.values.length &&
    value.times.every((t) => typeof t === 'number')
  )
}

export function isAvatarKeyframedAnimation(value: unknown): value is AvatarKeyframedAnimation {
  return (
    isRecord(value) &&
    typeof value.version === 'number' &&
    typeof value.pack === 'string' &&
    typeof value.duration === 'number' &&
    Array.isArray(value.vb) &&
    value.vb.length === 4 &&
    value.vb.every((n) => typeof n === 'number') &&
    Array.isArray(value.nodes) &&
    value.nodes.every(
      (node) =>
        isRecord(node) &&
        typeof node.id === 'string' &&
        typeof node.tag === 'string' &&
        (node.parent === null || typeof node.parent === 'string') &&
        typeof node.slot === 'number' &&
        (node.attrs === undefined || isRecord(node.attrs)) &&
        (node.tracks === undefined ||
          (isRecord(node.tracks) && Object.values(node.tracks).every(isTrack)))
    )
  )
}
