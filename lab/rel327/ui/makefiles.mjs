import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
/** Called by the workflow before the app runs: `node makefiles.mjs <dir with good.tar.zst> <the other architecture's file>`. */
function make(dir, other) {
  const flip = (from, to, part) => {
    fs.copyFileSync(from, to)
    const fd = fs.openSync(to, 'r+'), at = Math.floor(fs.statSync(to).size * part), b = Buffer.alloc(1)
    fs.readSync(fd, b, 0, 1, at)
    b[0] ^= 1
    fs.writeSync(fd, b, 0, 1, at)
    fs.closeSync(fd)
  }
  const good = `${dir}/good.tar.zst`
  // Two lines as in the release: the packed file, then the tar inside it.
  const sum = (file, of = file) => {
    const packed = execFileSync('sha256sum', [`${dir}/${of}.tar.zst`], { encoding: 'utf8' }).slice(0, 64)
    const inner = of
    const tar = execFileSync('bash', ['-c', `zstd -dqc '${dir}/${inner}.tar.zst' | sha256sum`], { encoding: 'utf8' }).slice(0, 64)
    fs.writeFileSync(`${dir}/${file}.tar.zst.sha256`, `${packed}  ${file}.tar.zst\n${tar}  ${file}.tar\n`)
  }
  sum('good')
  sum('cut', 'good')
  flip(good, `${dir}/flipped.tar.zst`, 0.6)
  sum('flipped', 'good')
  fs.copyFileSync(good, `${dir}/wrongsum.tar.zst`)
  const right = fs.readFileSync(`${dir}/good.tar.zst.sha256`, 'utf8')
  fs.writeFileSync(`${dir}/wrongsum.tar.zst.sha256`, right.replace(/^[0-9a-f]{64}/, '0'.repeat(64)))
  fs.copyFileSync(other, `${dir}/other.tar.zst`)
  sum('other')
  execFileSync('zstd', ['-dqf', good, '-o', `${dir}/a.tar`])
  // The program is by far the largest file of the archive, and lies in the middle of it.
  const list = execFileSync('tar', ['-tvRf', `${dir}/a.tar`], { encoding: 'utf8' }).split('\n').find((l) => l.endsWith('/orcad/orcad'))
  const block = +/block (\d+)/.exec(list)[1], size = +list.split(/\s+/)[4]
  const at = (block + 1) * 512 + Math.floor(size * 0.6)
  const fd = fs.openSync(`${dir}/a.tar`, 'r+'), b = Buffer.alloc(1)
  fs.readSync(fd, b, 0, 1, at)
  b[0] ^= 1
  fs.writeSync(fd, b, 0, 1, at)
  fs.closeSync(fd)
  execFileSync('zstd', ['-qf', '-3', '-T0', `${dir}/a.tar`, '-o', `${dir}/inside.tar.zst`])
  fs.rmSync(`${dir}/a.tar`)
  sum('inside')
  console.log(list, 'changed byte', at)
}
make(process.argv[2], process.argv[3])
