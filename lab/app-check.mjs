// the app's own unpack and identity code, unchanged by the fix, on a finished .tar
import { mkdtemp, readdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectAndExtractTar } from '../src/main/orcad/updates/orcad-release-tar.ts'
import { listOrcadArtifactFilenames, readOrcadArtifactIdentity } from '../src/main/orcad/artifact-slots/orcad-artifact-identity.ts'
const dir = await mkdtemp(join(tmpdir(), 'app-'))
await inspectAndExtractTar(process.argv[2], dir, new AbortController().signal)
const [top] = await readdir(dir); const slot = join(dir, top, 'orcad')
const said = /^orcad (.+)$/m.exec(await readFile(join(dir, top, 'VERSION'), 'utf8'))[1]
const got = await readOrcadArtifactIdentity(slot), names = await listOrcadArtifactFilenames(slot)
const driver = names.filter((n) => n.startsWith('agent-browser'))
console.log('APP CHECK', { said, got, match: said === got, driver, mode: driver[0] && ((await stat(join(slot, driver[0]))).mode & 0o777).toString(8) })
process.exit(said === got && driver.length === Number(process.argv[3]) ? 0 : 1)
