// LAB ONLY. Run in a terminal: records what it got from the server.
require('node:fs').writeFileSync(
  process.argv[2],
  JSON.stringify({
    execArgv: process.execArgv,
    environment: Object.entries(process.env).filter(
      ([k, v]) => k === 'NODE_OPTIONS' || v.includes('semi-space')
    )
  })
)
