import { run } from '../../edits.mjs'
await run(['firstmount', 'editor', 3, ['aba']], ['firstmount', 'editor', 1, ['paste', 'undo']])
