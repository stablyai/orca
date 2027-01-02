import type { z } from 'zod'
import { isSafeDisplayText } from '#shared/text/display-text-safety'

const MAX_PATH_LENGTH = 200
const OMITTED = '[…]'

function field(key: PropertyKey): string {
  if (typeof key === 'number') {
    return `[${key}]`
  }
  const name = String(key)
  if (name.length > MAX_PATH_LENGTH) {
    return OMITTED
  }
  if (/^[a-zA-Z_$][\w$]*$/.test(name)) {
    return `.${name}`
  }
  const quoted = JSON.stringify(name)
  return isSafeDisplayText(quoted) ? `[${quoted}]` : OMITTED
}

export function pluginPanelJsonPath(
  root: 'input' | 'output',
  issue: z.core.$ZodIssue | undefined
): string {
  let path: string = root
  // Only the matching array or record arm of z.json() has errors below the current value.
  while (issue?.code === 'invalid_union') {
    issue = issue.errors.find((branch) => branch[0]?.path.length)?.[0]
    if (!issue) {
      break
    }
    for (const key of issue.path) {
      const part = field(key)
      if (path.length + part.length > MAX_PATH_LENGTH - OMITTED.length) {
        return path + OMITTED
      }
      path += part
    }
  }
  return path
}
