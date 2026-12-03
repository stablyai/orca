import { describe, expect, it } from 'vitest'
import {
  extractDiffNotesContext,
  formatCrossWorkspaceNotesPrompt
} from './cross-workspace-notes-context'

describe('cross-workspace-notes-context', () => {
  it('formats git worktree, linked bot item, diff scope, and renames with exact header lines', () => {
    const prompt = [
      'File: src/new-name.ts',
      'Line: 42',
      'User comment: "Keep the retry guard intact"'
    ].join('\n')

    const diff = extractDiffNotesContext([
      { filePath: 'src/new-name.ts', oldPath: 'src/old-name.ts', scope: 'branch' },
      { filePath: 'src/other.ts', scope: 'unstaged' },
      { filePath: 'src/new-name.ts', oldPath: 'src/old-name.ts', scope: 'branch' }
    ])

    const formatted = formatCrossWorkspaceNotesPrompt(prompt, {
      worktreeId: 'repo-1::/Users/dev/worktrees/feat-auth',
      workspaceName: 'feat-auth\n(injected)',
      workspacePath: '/Users/dev/worktrees/feat-auth',
      repoName: 'orca',
      branch: 'refs/heads/feat/auth',
      baseRef: 'origin/main',
      sourceAgents: ['Codex', 'Claude'],
      botItem: {
        number: 42,
        title: 'Fix login\nredirect',
        status: 'working'
      },
      diff
    })

    expect(formatted).toBe(
      [
        '[Source workspace context]',
        'Workspace: feat-auth (injected) (id: repo-1::/Users/dev/worktrees/feat-auth)',
        'Repository: orca',
        'Branch: feat/auth',
        'Base ref: origin/main',
        'Path: /Users/dev/worktrees/feat-auth',
        'Bot item: #42 "Fix login redirect" (working)',
        'Active agents in workspace: Codex, Claude',
        'Diff scope: unstaged, branch',
        'Renamed files: src/old-name.ts -> src/new-name.ts',
        'Relative file paths below are relative to: /Users/dev/worktrees/feat-auth',
        '',
        'File: src/new-name.ts',
        'Line: 42',
        'User comment: "Keep the retry guard intact"'
      ].join('\n')
    )
  })

  it('omits git fields for folder workspaces, preserves Windows paths, and notes cross-host remote images', () => {
    const formatted = formatCrossWorkspaceNotesPrompt('## Browser Feedback\n- Button overlaps', {
      worktreeId: 'folder:fw-123',
      workspaceName: 'Scratch folder',
      workspacePath: 'C:\\Users\\dev\\workspace\\scratch',
      repoName: 'should-be-omitted',
      branch: 'main',
      baseRef: 'origin/main',
      isFolderWorkspace: true,
      hostLabel: 'linux-devbox',
      crossHost: true,
      unattachedRemoteImages: true
    })

    expect(formatted).toBe(
      [
        '[Source workspace context]',
        'Workspace: Scratch folder (id: folder:fw-123)',
        'Path: C:\\Users\\dev\\workspace\\scratch',
        'Host: linux-devbox',
        'Screenshots from this remote workspace could not be attached directly; refer to the image paths below on that host.',
        '',
        '## Browser Feedback',
        '- Button overlaps'
      ].join('\n')
    )
  })

  it('returns empty string for blank prompts and null diff metadata when notes have no scope or renames', () => {
    expect(
      extractDiffNotesContext([{ filePath: 'a.ts' }, { filePath: 'b.ts', oldPath: 'b.ts' }])
    ).toBeNull()
    expect(
      formatCrossWorkspaceNotesPrompt('   \n  ', {
        worktreeId: 'wt-1',
        workspaceName: 'demo'
      })
    ).toBe('')
  })
})
