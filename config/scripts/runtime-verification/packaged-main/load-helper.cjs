// Long-lived helpers wait for their parent after synchronous CommonJS initialization.
require(process.argv[2])
process.exit()
