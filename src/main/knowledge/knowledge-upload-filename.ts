import { posix } from 'node:path'

export function knowledgeUploadFilename(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
  const extension = posix.extname(normalized)
  const stem = normalized.slice(0, normalized.length - extension.length) || 'attachment'
  const filename =
    `${stem.slice(0, 120)}${extension.slice(0, 20)}`.replace(/[. ]+$/g, '') || 'attachment'
  return /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(filename)
    ? `file-${filename}`
    : filename
}
