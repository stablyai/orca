import { cpus, totalmem } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { statfs } from 'node:fs/promises'

async function probe(file, ...args) {
  try {
    return (await promisify(execFile)(file, args, { timeout: 1000, maxBuffer: 65536 })).stdout
  } catch {
    return ''
  }
}

export function sensor() {
  let last
  return async () => {
    const at = performance.now()
    let times = []
    try {
      times = cpus().map((c) => c.times)
    } catch {
      last = undefined
    }
    const total = times.flatMap(Object.values).reduce((x, y) => x + y, 0)
    const idle = times.reduce((x, t) => x + t.idle, 0)
    let level, swap, availableMemoryBytes
    if (process.platform === 'darwin') {
      const vm = await probe('/usr/bin/vm_stat')
      swap = Number(/^Swapouts:\s*(\d+)/m.exec(vm)?.[1])
      level =
        Number(
          (await probe('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level')).trim()
        ) || null
      const pct = Number(
        /free percentage:\s*(\d+)%/.exec(await probe('/usr/bin/memory_pressure', '-Q'))?.[1]
      )
      if (pct >= 0 && pct <= 100) {
        availableMemoryBytes = (totalmem() * pct) / 100
      }
    }
    const disk = await statfs(process.cwd()).catch(() => null)
    const cpu = last && total > last.total ? 1 - (idle - last.idle) / (total - last.total) : null
    const out = last && swap >= last.swap ? ((swap - last.swap) * 1000) / (at - last.at) : null
    last = { at, total, idle, swap }
    return {
      cpu,
      out,
      level,
      swap: Number.isFinite(swap) ? swap : null,
      freeDiskBytes: disk ? disk.bavail * disk.bsize : null,
      availableMemoryBytes: availableMemoryBytes ?? null,
      at
    }
  }
}

export class Governor {
  width = 2
  hot = 0
  cool = null
  frozen = false
  normalSince = null
  update(s) {
    const now = s.at
    if (now - this.previous > 5000) {
      this.hot = 0
      this.cool = null
      this.normalSince = null
    }
    this.previous = now
    if (s.level >= 4) {
      this.frozen = true
      this.normalSince = null
    }
    const valid =
      s.cpu >= 0 &&
      s.cpu <= 1 &&
      Number.isFinite(s.cpu) &&
      [1, 2].includes(s.level) &&
      Number.isFinite(s.out) &&
      s.out >= 0
    if (this.frozen) {
      if (s.level !== 1 || !valid || s.out > 0) {
        this.normalSince = null
      } else {
        this.normalSince ??= now
      }
      if (this.normalSince !== null && now - this.normalSince >= 20000) {
        this.frozen = false
      }
    }
    this.hot = valid && (s.cpu >= 0.85 || s.out > 0) ? this.hot + 1 : 0
    if (!valid || this.frozen || s.level >= 2 || this.hot >= 3) {
      this.cool = null
      this.width = 1
    } else if (s.cpu < 0.65 && s.out === 0) {
      this.cool ??= now
      if (now - this.cool >= 30000) {
        this.width = 2
      }
    } else {
      this.cool = null
    }
    return this.frozen ? 0 : this.width
  }
}
