require(process.env.ORCA_E2E_QA_GUARD || './cc-guard.cjs')
const f = process.env.ORCA_E2E_QA_ENTRY
delete process.env.ORCA_E2E_QA_ENTRY
process.argv[1] = f
require(f)
