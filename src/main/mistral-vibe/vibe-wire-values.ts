export type VibeObject = Record<string, unknown>

const isVibeObject = (value: unknown): value is VibeObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function vibeObject(value: unknown): VibeObject {
  if (!isVibeObject(value)) {
    throw new SyntaxError('Invalid Vibe object')
  }
  return value
}

export function vibeObjects(value: unknown): VibeObject[] {
  if (value == null) {
    return []
  }
  if (!Array.isArray(value)) {
    throw new SyntaxError('Invalid Vibe list')
  }
  return value.map(vibeObject)
}

export function vibeString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new SyntaxError('Invalid Vibe string')
  }
  return value
}

export function vibeNumber(value: unknown): number {
  if (value == null) {
    return 0
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new SyntaxError('Invalid Vibe number')
  }
  return value
}

export function applyVibePatch(value: VibeObject, patches: unknown): VibeObject {
  const result = structuredClone(value)
  for (const patch of vibeObjects(patches)) {
    const path = vibeString(patch.path)
    if (!path.startsWith('/')) {
      throw new Error('Invalid Vibe patch path')
    }
    const parts = path
      .slice(1)
      .split('/')
      .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    if (parts.some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))) {
      throw new Error('Unsafe Vibe patch path')
    }
    let target: VibeObject | unknown[] = result
    for (const part of parts.slice(0, -1)) {
      if (
        Array.isArray(target) &&
        (!/^(0|[1-9]\d*)$/.test(part) || Number(part) >= target.length)
      ) {
        throw new Error('Invalid Vibe array index')
      }
      if (!Object.hasOwn(target, part)) {
        throw new Error('Missing Vibe patch parent')
      }
      const next: unknown = Array.isArray(target) ? target[Number(part)] : target[part]
      if (!Array.isArray(next) && !isVibeObject(next)) {
        throw new Error('Missing Vibe patch parent')
      }
      target = next
    }
    const key = parts.at(-1)!
    if (patch.op !== 'add' && !Object.hasOwn(target, key)) {
      throw new Error('Missing Vibe patch target')
    }
    const previous = Array.isArray(target) ? target[Number(key)] : target[key]
    let replacement = patch.value
    if (patch.op === 'test') {
      if (JSON.stringify(previous) !== JSON.stringify(replacement)) {
        throw new Error('Vibe patch test failed')
      }
      continue
    }
    if (patch.op === 'append') {
      if (typeof previous === 'string' && typeof replacement === 'string') {
        replacement = previous + replacement
      } else if (Array.isArray(previous) && Array.isArray(replacement)) {
        replacement = [...previous, ...replacement]
      } else {
        throw new Error('Invalid Vibe append patch')
      }
    } else if (!['add', 'replace', 'remove'].includes(vibeString(patch.op))) {
      throw new Error('Unsupported Vibe patch operation')
    }
    if (Array.isArray(target)) {
      const index = key === '-' ? target.length : Number(key)
      if (
        (key !== '-' && !/^(0|[1-9]\d*)$/.test(key)) ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index > target.length ||
        (patch.op !== 'add' && index === target.length)
      ) {
        throw new Error('Invalid Vibe array index')
      }
      if (patch.op === 'remove') {
        target.splice(index, 1)
      } else if (patch.op === 'add') {
        target.splice(index, 0, replacement)
      } else {
        target[index] = replacement
      }
    } else if (patch.op === 'remove') {
      delete target[key]
    } else {
      target[key] = replacement
    }
  }
  return result
}

export type VibeRequest = (
  method: string,
  params: unknown,
  options?: { timeoutMs?: number | null }
) => Promise<unknown>
