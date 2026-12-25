import { run } from '../../rewind-letter.mjs'
await run(['copy', false, 'folder'], ['net', false, 'folder'], ['worktree', false, 'folder'])
