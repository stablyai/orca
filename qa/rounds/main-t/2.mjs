import { run } from '../../edits.mjs'
await run(['switching', true, { focus: null }], ['switching', false, { focus: null, wtFirst: true }])
