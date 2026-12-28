// LAB ONLY. Loads every addon as on musl: without the trim function.
const real = process.dlopen
process.dlopen = function (module, ...rest) {
  real.call(this, module, ...rest)
  if (module.exports && 'trimMalloc' in module.exports) {
    delete module.exports.trimMalloc
    if (process.env.TRIM_LOG) {
      require('node:fs').appendFileSync(`${process.env.TRIM_LOG}.hidden`, `${process.pid}\n`)
    }
  }
}
