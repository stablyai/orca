import { describe, expect, it } from 'vitest'
import {
  extractDiffNotesContext,
  formatCrossWorkspaceNotesPrompt,
  formatUnsupportedHostImageUploadPrompt,
  resolveCrossHostNoteImageUpload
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

  it('handles unsupported host fallback, partial image upload failures, and total upload failure', () => {
    const prompt = 'Check /tmp/shot-1.png and /tmp/shot-2.png and /tmp/shot-3.png'

    expect(formatUnsupportedHostImageUploadPrompt(prompt)).toBe(
      `${prompt}\n\nNote: Screenshots could not be attached because this paired host does not support chat image uploads; the local image paths above are not accessible from this host.`
    )

    expect(
      resolveCrossHostNoteImageUpload(prompt, {
        uploaded: [{ sourcePath: '/tmp/shot-1.png', path: '/remote/shot-1.png' }],
        failed: [{ sourcePath: '/tmp/shot-2.png', reason: 'EACCES\npermission denied' }],
        skipped: [{ sourcePath: '/tmp/shot-3.png', reason: 'missing' }]
      })
    ).toEqual({
      prompt: [
        'Check /remote/shot-1.png and /tmp/shot-2.png and /tmp/shot-3.png',
        '',
        'Note: Some screenshots could not be attached and their local paths above are not accessible from this host:',
        '- /tmp/shot-2.png (EACCES permission denied)',
        '- /tmp/shot-3.png (skipped: missing)'
      ].join('\n'),
      attachmentPaths: ['/remote/shot-1.png']
    })

    expect(
      resolveCrossHostNoteImageUpload(prompt, {
        uploaded: [{ sourcePath: '/tmp/shot-1.png', path: '/remote/shot-1.png' }],
        failed: [],
        skipped: []
      })
    ).toEqual({
      prompt: 'Check /remote/shot-1.png and /tmp/shot-2.png and /tmp/shot-3.png',
      attachmentPaths: ['/remote/shot-1.png']
    })

    expect(
      resolveCrossHostNoteImageUpload(prompt, {
        uploaded: [],
        failed: [{ sourcePath: '/tmp/shot-1.png', reason: 'network error' }],
        skipped: []
      })
    ).toEqual({
      prompt: [
        'Check /tmp/shot-1.png and /tmp/shot-2.png and /tmp/shot-3.png',
        '',
        'Note: Screenshots could not be attached and their local paths above are not accessible from this host:',
        '- /tmp/shot-1.png (network error)'
      ].join('\n'),
      attachmentPaths: []
    })
  })
})
