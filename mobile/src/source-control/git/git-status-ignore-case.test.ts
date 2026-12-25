import { describe, expect, it } from 'vitest'
import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration
} from '../../../../src/shared/git/status/git-path-decoration'
import { gitStatusHostPayloadSchema } from './git-status-reply-schema'

describe('mobile gitStatusHostPayloadSchema ignoreCase', () => {
  it('preserves ignoreCase from host status payloads and salvages invalid values', () => {
    const enabled = gitStatusHostPayloadSchema.parse({
      entries: [{ path: 'src/components/Card.tsx', status: 'modified', area: 'unstaged' }],
      ignoreCase: true
    })
    expect(enabled.ignoreCase).toBe(true)
    const fileMap = buildStatusMap(enabled.entries, enabled.ignoreCase === true)
    const folderMap = buildFolderStatusMap(enabled.entries, enabled.ignoreCase === true)
    expect(getPathDecoration(fileMap, 'src/Components/Card.tsx')).toBe('modified')
    expect(getPathDecoration(folderMap, 'src/Components')).toBe('modified')

    const legacy = gitStatusHostPayloadSchema.parse({
      entries: [{ path: 'src/components/Card.tsx', status: 'modified', area: 'unstaged' }]
    })
    expect(legacy.ignoreCase).toBeUndefined()

    const malformed = gitStatusHostPayloadSchema.parse({
      entries: [],
      ignoreCase: 'yes'
    })
    expect(malformed.ignoreCase).toBeUndefined()
  })
})
