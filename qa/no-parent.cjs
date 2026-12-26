// a dev build quits when its parent process is gone, and a relaunched Orca's parent always is
if (process.versions.electron && !process.argv.some((a) => a.startsWith('--type='))) Object.defineProperty(process, 'ppid', { get: () => 0 })
