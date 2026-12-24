import { run } from '../../edits.mjs'
await run(['crash', '^switching', 0], ['crash', '^switching', 500], ['crash', '^finishing', 0])
