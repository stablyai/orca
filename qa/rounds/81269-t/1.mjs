import { run } from '../../edits.mjs'
await run(['switching', true, {}], ['switching', true, { focus: 'on' }], ['switching', true, { focus: 'return', tab: false }])
