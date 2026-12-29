const { run } = await import('../../auto-retry.mjs')
await run('stop', 'window')
