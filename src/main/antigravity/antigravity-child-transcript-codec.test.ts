import { describe, expect, it } from 'vitest'
import { buildChildStepUpdates } from './antigravity-child-transcript-codec'

describe('buildChildStepUpdates', () => {
  it('infers edit kind and file basename for write_to_file and multi_replace_file_content', () => {
    const updates = buildChildStepUpdates('child-1', 1, {
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        {
          name: 'write_to_file',
          args: { TargetFile: '"/repo/src/new-file.ts"', CodeContent: '"export const x = 1"' }
        },
        {
          name: 'multi_replace_file_content',
          args: { TargetFile: '"/repo/src/editor.ts"' }
        }
      ]
    })

    expect(updates).toMatchObject([
      {
        sessionUpdate: 'tool_call',
        name: 'write_to_file',
        kind: 'edit',
        title: 'write_to_file new-file.ts'
      },
      {
        sessionUpdate: 'tool_call',
        name: 'multi_replace_file_content',
        kind: 'edit',
        title: 'multi_replace_file_content editor.ts'
      }
    ])
  })

  it('formats titles from AbsolutePath, TargetFile, DirectoryPath, and file_path keys', () => {
    const updates = buildChildStepUpdates('child-1', 2, {
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        {
          name: 'view_file',
          args: { AbsolutePath: '"/repo/src/app.ts"' }
        },
        {
          name: 'replace_file_content',
          args: { TargetFile: '"/repo/src/utils.ts"' }
        },
        {
          name: 'list_dir',
          args: { DirectoryPath: '"/repo/src/components"' }
        },
        {
          name: 'read_file',
          args: { file_path: '"/repo/README.md"' }
        }
      ]
    })

    expect(updates).toMatchObject([
      { name: 'view_file', kind: 'read', title: 'view_file app.ts' },
      { name: 'replace_file_content', kind: 'edit', title: 'replace_file_content utils.ts' },
      { name: 'list_dir', kind: 'read', title: 'list_dir components' },
      { name: 'read_file', kind: 'read', title: 'read_file README.md' }
    ])
  })

  it('preserves existing Path, path, CommandLine, and post_message formatting', () => {
    const updates = buildChildStepUpdates('child-1', 3, {
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'edit_file', args: { Path: '"/repo/src/a.ts"' } },
        { name: 'read_file', args: { path: '"/repo/src/b.ts"' } },
        { name: 'run_command', args: { CommandLine: '"pnpm test"' } },
        { name: 'post_message', args: { text: '"Finished checking files"' } }
      ]
    })

    expect(updates).toMatchObject([
      { name: 'edit_file', kind: 'edit', title: 'edit_file a.ts' },
      { name: 'read_file', kind: 'read', title: 'read_file b.ts' },
      { name: 'run_command', kind: 'execute', title: 'pnpm test' },
      { name: 'post_message', kind: 'other', title: 'post_message Finished checking files' }
    ])
  })
})
