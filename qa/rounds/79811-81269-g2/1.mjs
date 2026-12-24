import { run } from '../../edits.mjs'
await run(['early', 'type'], ['early', 'discard'], ['early', 'save'], ['crash', '^finishing', 0])
