import { inlineEditLimit, type Preview, type Source } from './protocol'

export type Draft = Preview & {
  workspaceKey: string
  file: Source
  original: string
  saving: boolean
  message: string
  readOnlyReason?: string
}

const encoder = new TextEncoder()

export function tooLarge(text: string) {
  return text.length > inlineEditLimit || encoder.encode(text).byteLength > inlineEditLimit
}

export function draftText(original: string, value: string) {
  return original.includes('\r\n') && !/(?<!\r)\n/.test(original)
    ? value.replaceAll('\n', '\r\n')
    : value
}
