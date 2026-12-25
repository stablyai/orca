import { run } from '../../edits.mjs'
await run(['firstmount', 'editor', 1, ['paste', 'undo', 'paste', 'undo']], ['firstmount', 'terminal', 2, ['aba']], ['firstmount', 'chat', 2, ['aba']])
