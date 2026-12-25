// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { journalSqlWorkerPath } from './journal-sql-worker-bundle.test-fixture'

/** Observe the native source calls and fork snapshots at the real worker boundary. */
export function custodyTestWorker(
  root: string,
  options: { raceWinner?: string; source?: string; trace?: string; traceStats?: boolean }
): string {
  const path = join(root, 'custody-writer.cjs')
  const bundle = readFileSync(journalSqlWorkerPath(), 'utf8')
  const snapshot = 'return { stages: new Map(this.live), sources: new Map(this.sources) };'
  if (!bundle.includes(snapshot)) {
    throw new Error('journal test worker could not find the fork snapshot')
  }
  writeFileSync(
    path,
    `
const { raceWinner, source, trace, traceStats } = ${JSON.stringify(options)};
const fs = require('node:fs');
function traceCustodyTestOperation(event) {
  if (trace) fs.appendFileSync(trace, event + '\\n');
}
if (source && trace && traceStats) {
  for (const method of ['statSync', 'lstatSync']) {
    const orig = fs[method];
    fs[method] = (target, ...rest) => {
      if (typeof target === 'string' && target.startsWith(source)) {
        traceCustodyTestOperation('stat');
      }
      return orig(target, ...rest);
    };
  }
}
if (raceWinner) {
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    if (to.endsWith('agent-session-domain.db')) {
      link(raceWinner, to);
      fs.unlinkSync(raceWinner);
    }
    return link(from, to);
  };
}
if (source && trace) {
  const builtin = process.getBuiltinModule.bind(process);
  const sqlite = builtin('node:sqlite');
  process.getBuiltinModule = (name) => name === 'node:sqlite'
    ? { ...sqlite, DatabaseSync: class extends sqlite.DatabaseSync {
        constructor(path, options) {
          super(path, options);
          this.custodySource = path === source && options.readOnly;
          if (this.custodySource) traceCustodyTestOperation('open');
        }
        close() {
          const result = super.close();
          if (this.custodySource) traceCustodyTestOperation('close');
          return result;
        }
        prepare(sql) {
          const statement = super.prepare(sql);
          if (!this.custodySource || !/\\bFROM\\s+(?:main\\.)?agent_session_attachment_claims\\b/i.test(sql)) {
            return statement;
          }
          if (sql.startsWith('EXPLAIN')) return statement;
          const lookup = /^SELECT 1 .*WHERE upload_id IN /is.test(sql);
          for (const method of ['get', 'all', 'iterate']) {
            const run = statement[method].bind(statement);
            statement[method] = (...args) => {
              traceCustodyTestOperation(lookup && method === 'get' && !this.isTransaction ? 'seek' : 'walk');
              return run(...args);
            };
          }
          return statement;
        }
      } }
    : builtin(name);
}
${bundle.replace(snapshot, `traceCustodyTestOperation('fork snapshot'); ${snapshot}`)}
`
  )
  return path
}
