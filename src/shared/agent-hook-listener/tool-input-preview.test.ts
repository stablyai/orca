import { describe, expect, it } from 'vitest'
import { deriveFallbackToolInputPreview, deriveToolInputPreview } from './tool-input-preview'

describe('tool-input-preview Grok target fields', () => {
  it('extracts target_file for read_file and target_directory for list_dir', () => {
    expect(
      deriveToolInputPreview('read_file', {
        variant: 'ReadFile',
        target_file: '/workspace/src/app.ts'
      })
    ).toBe('/workspace/src/app.ts')
    expect(
      deriveToolInputPreview('list_dir', {
        variant: 'ListDir',
        target_directory: '/workspace/project'
      })
    ).toBe('/workspace/project')
  })

  it('keeps existing key precedence for read_file and list_dir', () => {
    expect(
      deriveToolInputPreview('read_file', {
        file_path: '/workspace/primary.ts',
        target_file: '/workspace/secondary.ts'
      })
    ).toBe('/workspace/primary.ts')
    expect(
      deriveToolInputPreview('list_dir', {
        DirectoryPath: '/workspace/primary',
        target_directory: '/workspace/secondary'
      })
    ).toBe('/workspace/primary')
  })

  it('extracts target_file and target_directory in fallback previews', () => {
    expect(deriveFallbackToolInputPreview({ target_file: '/workspace/src/app.ts' })).toBe(
      '/workspace/src/app.ts'
    )
    expect(deriveFallbackToolInputPreview({ target_directory: '/workspace/project' })).toBe(
      '/workspace/project'
    )
  })
})
