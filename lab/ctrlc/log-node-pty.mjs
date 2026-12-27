// LAB ONLY. log-node-pty.mjs <unixTerminal.js>: a Mac's Node server writes with node-pty, so its write gets the host's log line.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
const file = process.argv[2]
let s = readFileSync(file, 'utf8')
const swap = (from, to) => {
  if (s.split(from).length !== 2) {
    throw new Error(`not there exactly once: ${from}`)
  }
  s = s.replace(from, () => to)
}
swap(
  'var CustomWriteStream = ',
  `var labHopLog;
var labHop = function (stream, task, written, misses, err) {
    var path = process.env.ORCA_LAB_HOPS;
    var from = task.offset, piece = task.buffer.subarray(from, written ? from + written : undefined);
    // A stuck write retries for ever; its first misses and every 512th are enough.
    if (!path || !piece.includes(3) || (!written && misses > 4 && misses % 512)) { return; }
    labHopLog = labHopLog || fs.openSync(path, 'a');
    fs.writeSync(labHopLog, JSON.stringify({ hop: written ? 'host-wrote' : 'host-busy', t: Date.now(), by: 'node-pty', pid: stream._labPid, queued: misses > 0 || stream._writeQueue.length > 1, misses: misses, err: err }) + '\\n');
};
var CustomWriteStream = `
)
swap('        // setup\n', '        _this._writeStream._labPid = term.pid;\n        // setup\n')
swap(
  "            if (err.code !== 'EAGAIN'",
  "            labHop(this, task, 0, misses, err.code);\n            if (err.code !== 'EAGAIN'"
)
swap(
  '        task.offset += written;\n',
  '        if (written) { labHop(this, task, written, misses); }\n        task.offset += written;\n'
)
// A new file: the old one can be shared with pnpm's store.
rmSync(file)
writeFileSync(file, s)
