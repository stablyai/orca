// packs a skill folder with the app's own packer: bun skill-pack.ts <checkout> <skill folder> <archive> <package id>
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
const [, , root, sourceDirectory, archivePath, packageId] = process.argv
const { createSkillPackageArchive } = await import(pathToFileURL(join(root, 'src/main/skills/package-archive/skill-package-creation.ts')).href)
const r = await createSkillPackageArchive({ sourceDirectory, archivePath, packageId, versionId: 'version-1' })
console.log('PACK ' + JSON.stringify({ packageId, versionId: 'version-1', packageDigest: r.manifest.packageDigest, archiveSha256: r.archiveSha256, compressedBytes: r.compressedBytes }))
console.log('MANIFEST ' + JSON.stringify(r.manifest))
