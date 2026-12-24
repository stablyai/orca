import { run } from '../../edits.mjs'
await run(['switching', false, { wtFirst: true }], ['switching', false, { wtFirst: true, focus: 'on' }], ['switching', false, { wtFirst: true, focus: 'return', tab: false }])
