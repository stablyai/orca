/**
 * worker/host/deps-shell.mjs —— F-739：回收之后那层「只剩依赖壳」的目录，当场收掉。
 *
 * WHY：`git worktree remove` 在 Windows 上经常「元数据已注销、目录删不掉」，而它删不掉的到底是什么——
 * 评审侧现读量过：每棵树 `链接 1011 / 实目录 75 / 普通文件 0`，**一个真实文件都没有**，全是 D72 那条依赖
 * 通道（`worktree-deps.mjs` 的 `DEP_LINK_REL` 挂载点 + F-729 的逐包链接）留下的壳。`recycle.mjs` 从此只报
 * `recycled_dir_pending` 就返回，而这条面从来不删目录本身；第二次发同一个 taskId 又因 `repo_unresolved`
 * 进不了候选——**pending 之后没有任何东西回头收尾**，于是壳累积在磁盘上，产品在把活儿推给评审人的手
 * （T-183/184 那一波就是评审侧手工 lstat 分派清掉的）。本模块是那把手工刀的正经形状：只收壳，不是壳就
 * 什么都别删。
 *
 * 为什么不能用现成的删除器（这一条是本模块存在的全部理由）：实测残留壳的顶层 693 条链接里 **686 条指向
 * 全局 store `D:/.pnpm-store/v11/links/…`**，只有 7 条落主仓 `node_modules`。任何「跟着链接递归删」的写法
 * 一旦穿透，伤的不是这一棵树，而是**所有工作树共用的那个 store**。`fs.rm(..., {recursive:true})` / `rimraf`
 * / `rm -r` 都算这一类，本模块一律不用，也不 spawn 任何命令——签名里没有 `execFile`：这里没有需要跑的外部
 * 程序，留一个用不上的注入口只会让人以为可以往里塞 `rm`。
 *
 * 三条形而不动的规矩：
 * 1) **只按 `lstat` 分派，三件事**：链接 → `unlink` 链接**本身**（绝不 realpath 之后再操作目标）；
 *    真实目录 → 先递归子项、**清空之后**才 `rmdir`；既不是链接也不是目录（普通文件、认不出的 reparse）
 *    → **立刻停手**，已删的不回滚（壳本来就该没了），后续项一概不碰。没有第四件事。
 * 2) **前置否决在动手之前判完**：顶层项集合必须是 `{DEP_LINK_REL}`（多一项 `.git` 或任何源码就整棵不碰）、
 *    条目总数超上限也不碰。判据用 `DEP_LINK_REL` 拼，不硬编码字符串——造壳的和拆壳的必须同源。
 * 3) **路径只从调用方已有的任务记录来**（`recycle.mjs` 传的是 `tasks.worktree_path` 原值，与
 *    `worktree-salvage.mjs` 同一条纪律）。本模块自己不接受「用户指定的目录」、不拼接、不回退猜测。
 *
 * 幂等与失败形状：root 本来不存在 → `ok:true` + `alreadyGone:true`，不抛。`EBUSY/EPERM`（Windows 上句柄
 * 没放是**常态**，正是它当初 pending 的原因）→ `ok:false` + `reason:'io_failed'` + `errno`，一次为限、
 * 绝不重试、绝不往上抛——把「收尾没成」变成整次 recycle 的 error 是 F-739 明确不许的形状。
 *
 * 平台：Windows 上壳里既有 junction（D72 整目录通道）也有逐包链接，两者 `lstat` 都报 `isSymbolicLink()`、
 * `unlink` 都只摘条目不动目标（`deps-shell.test.mjs` 第 1 条用哨兵文件把这条钉死）；POSIX 同口径。
 */

import { lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'

import { DEP_LINK_REL } from './worktree-deps.mjs'

/** 一次收尾最多核查多少条目。实测壳 ~1086 项；超限说明树形失控或根本不是壳，宁可不删。 */
export const DEPS_SHELL_ENTRY_LIMIT = 4_000

/**
 * `reason` 全集（`null` = 没否决）。新增必须同步 deps-shell.test.mjs 的点名用例。
 * `residual` 只覆盖「子项明明清完、目录却还非空」= 这几秒里有别的进程往回写，与 io_failed 分开记。
 */
export const DEPS_SHELL_REASONS = Object.freeze([
  'not_a_shell',
  'too_many',
  'io_failed',
  'residual'
])

/**
 * 收尾一棵可能是壳的目录。不做任何「大概是的就删」：前置否决都在动手之前判完。
 * @param {string} root 目标目录原值（调用方从任务记录取；本模块不拼、不改、不猜）
 * @param {{ limit?: number, lstat?: Function, readdir?: Function,
 *   unlink?: Function, rmdir?: Function }} [options]
 *   `limit` = 条目总数上限，超限整棵不碰；四个 fs 位是**只喂测试的注入缝**（F-741 §2.1：
 *   「收尾失败绝不外抛」这个形状在真 fs 下构造不出来），缺省一律走本模块 import 的真模块，
 *   `recycle.mjs` 的调用点不传它们，默认路径行为逐字节不变。
 * @returns {Promise<{ ok: boolean, removedLinks: number, removedDirs: number, refused: number,
 *   reason: string|null, errno: string|null, alreadyGone: boolean, stopWhere?: string }>}
 */
export async function sweepDepsShell(root, options = {}) {
  try {
    return await sweepShellRoot(root, options)
  } catch (cause) {
    // 到不了这里（每个 fs 调用都各自兜了），兜的正是「到不了这里居然发生了」：宁可报没收成，
    // 也不许一条意外穿到回收面上，把整次 recycle 变成 error。已删的计数在这一格丢掉。
    return verdict({ ok: false, refused: 1, reason: 'io_failed', errno: codeOf(cause) })
  }
}

/**
 * 收尾证词（进 recycle 的 detail）：只有枚举与计数，没有任何路径或命令输出原文。
 * `ok:false` 的证词直接读 `sweep.reason`：`verdict()` 的每条 `ok:false` 路径都自带 reason，
 * F-741 §2.2.4 量过那个 `?? 'residual'` 兜底不可达，删掉——`residual` 由 `rmdir` 的 ENOTEMPTY
 * 产出（见 deps-shell-contract.test.mjs 的产出用例），不再靠这里编一个没人证明存在过的值。
 *
 * F-753 §2.1：停过手的路径额外点名**停在哪一格**（后缀 `@<where>`），没停手（`ok:true` /
 * `alreadyGone` / 前置否决）一律不拼，读数逐字节同旧。`<where>` 只有三种取值：`root`（根目录那一刀）、
 * `count`（只读计数侧）、**失败子项在 `readdir` 里那一段的名字**——永远是单段名而不是路径，证词要进
 * 回收响应体（台账 §48.5-3 刚为这条翻过车）。拼在末尾而非 errno 之后是实测决定的：
 * `recycle.git.test.mjs:292` 把 `…\) links=\d+ dirs=\d+` 钉在 errno 与计数之间，插在中间会弄红一格
 * 白名单外的存量用例；而 brief §2.1 说的「后缀缺席即兼容」按字面也就是后缀。
 */
export function describeShellSweep(sweep) {
  const tag = sweep.alreadyGone === true ? 'absent' : sweep.ok === true ? 'cleared' : sweep.reason
  const errno = typeof sweep.errno === 'string' && sweep.errno !== '' ? `(${sweep.errno})` : ''
  const counts = `links=${sweep.removedLinks} dirs=${sweep.removedDirs}`
  return `depsShell=${tag}${errno} ${counts}${namedStop(sweep.stopWhere)}`
}

/** 停手位置只认单段名：带分隔符、带盘符或压根没停手的一概不拼进证词。 */
function namedStop(where) {
  const single = typeof where === 'string' && where !== '' && !/[\\/]/.test(where)
  return single ? `@${where}` : ''
}

async function sweepShellRoot(root, options) {
  const fs = fsOf(options)
  const limit =
    Number.isFinite(options.limit) && Math.trunc(options.limit) > 0
      ? Math.trunc(options.limit)
      : DEPS_SHELL_ENTRY_LIMIT
  if (typeof root !== 'string' || root.trim() === '') {
    return verdict({ ok: false, refused: 1, reason: 'not_a_shell' })
  }
  let rootStat
  try {
    rootStat = await fs.lstat(root)
  } catch (err) {
    if (err?.code === 'ENOENT') {return verdict({ alreadyGone: true })}
    return verdict({ ok: false, refused: 1, reason: 'io_failed', errno: codeOf(err) })
  }
  // root 自己是链接（或文件）时 lstat 就不再 isDirectory：那不是「一棵壳」，那是别人指出去的一条路径，
  // unlink 它等于替调用方搬家——本模块只清「确认过的壳目录」里面的东西。
  if (!rootStat.isDirectory()) {
    return verdict({ ok: false, refused: 1, reason: 'not_a_shell' })
  }
  let top
  try {
    top = (await fs.readdir(root)).sort()
  } catch (err) {
    return verdict({ ok: false, refused: 1, reason: 'io_failed', errno: codeOf(err) })
  }
  // 空目录也算壳（`worktree remove` 只剩一个占位目录正是这种），所以判「不许多」而不是「必须有」。
  if (top.length > 1 || (top.length === 1 && top[0] !== DEP_LINK_REL)) {
    return verdict({ ok: false, refused: top.length, reason: 'not_a_shell' })
  }

  const acc = { removedLinks: 0, removedDirs: 0, refused: 0, entries: 0 }
  const counted = await countEntries(root, acc, limit, fs)
  if (counted.stopped) {
    return verdict({
      ok: false,
      ...tally(acc),
      refused: 1,
      reason: 'io_failed',
      errno: counted.errno,
      stopWhere: counted.where
    })
  }
  if (acc.entries > limit) {
    return verdict({ ok: false, refused: acc.entries, reason: 'too_many' })
  }

  const swept = await sweepDir(root, acc, fs)
  if (swept.stopped) {
    return verdict({
      ok: false,
      ...tally(acc),
      reason: swept.reason ?? 'io_failed',
      errno: swept.errno ?? null,
      stopWhere: swept.where
    })
  }
  // 子项清完才轮到 root 自己（rmdir 是唯一能同时验「真的空了」与「没被占用」的那一次 syscall）。
  try {
    await fs.rmdir(root)
  } catch (err) {
    const code = codeOf(err)
    return verdict({
      ok: false,
      ...tally(acc),
      refused: 1,
      reason: code === 'ENOTEMPTY' ? 'residual' : 'io_failed',
      errno: code,
      stopWhere: 'root'
    })
  }
  return verdict({ ...tally(acc), removedDirs: acc.removedDirs + 1 })
}

/** 统一返回形状：计数永远在场，调用方不必分辨「否决」与「没删成」。 */
function verdict(over = {}) {
  return {
    ok: true,
    removedLinks: 0,
    removedDirs: 0,
    refused: 0,
    reason: null,
    errno: null,
    alreadyGone: false,
    ...over
  }
}

/** 只把三个计数搬出去——`acc.entries`（判据用的临时数）不进返回体。 */
function tally(acc) {
  return { removedLinks: acc.removedLinks, removedDirs: acc.removedDirs, refused: acc.refused }
}

/** F-741 §2.1 的注入缝：非函数的一概不认，所以缺省路径与没开缝之前逐字节同。 */
function fsOf(options) {
  return {
    lstat: typeof options.lstat === 'function' ? options.lstat : lstat,
    readdir: typeof options.readdir === 'function' ? options.readdir : readdir,
    unlink: typeof options.unlink === 'function' ? options.unlink : unlink,
    rmdir: typeof options.rmdir === 'function' ? options.rmdir : rmdir
  }
}

function codeOf(err) {
  return typeof err?.code === 'string' ? err.code : 'error'
}

/**
 * 停手（普通文件、认不出的 reparse、任何 fs 报错）：调用链整体停止，后续项不再碰。
 * `where` 是把这一格的名字**留住**——旧形状里条目名在 stop 手里被丢掉，读的人只能从
 * `links=0 dirs=0` 反推「停在最外层」，那是读出来的结论，不是写出来的（F-753 §0.1）。
 */
function stop(where, why) {
  return { stopped: true, where, ...why }
}

const goOn = { stopped: false }

/**
 * 只读地数一遍（前置否决用）。链接算叶子、不展开，所以这里**永不**跟着链接走。
 * 数到超过上限就立刻收工—— caller 只看 `entries > limit`，多几个少几个不影响结论。
 */
async function countEntries(dir, acc, limit, fs) {
  let names
  try {
    names = await fs.readdir(dir)
  } catch (err) {
    return stop('count', { errno: codeOf(err) })
  }
  for (const name of names) {
    let st
    try {
      st = await fs.lstat(path.join(dir, name))
    } catch (err) {
      return stop('count', { errno: codeOf(err) })
    }
    acc.entries += 1
    if (acc.entries > limit) {return goOn}
    if (st.isSymbolicLink() || !st.isDirectory()) {continue}
    const inner = await countEntries(path.join(dir, name), acc, limit, fs)
    if (inner.stopped) {return inner}
  }
  return goOn
}

/**
 * 删一遍——规矩 1 的那三个分支，逐个 `lstat`。名字排序后再走：`readdir` 的顺序不是契约，
 * 而「停在它面前、绝不再碰后续项」必须是可以复现的。
 */
async function sweepDir(dir, acc, fs, here = 'root') {
  let names
  try {
    names = (await fs.readdir(dir)).sort()
  } catch (err) {
    acc.refused += 1
    return stop(here, { reason: 'io_failed', errno: codeOf(err) })
  }
  for (const name of names) {
    const full = path.join(dir, name)
    let st
    try {
      st = await fs.lstat(full)
    } catch (err) {
      acc.refused += 1
      return stop(name, { reason: 'io_failed', errno: codeOf(err) })
    }
    if (st.isSymbolicLink()) {
      try {
        await fs.unlink(full)
      } catch (err) {
        acc.refused += 1
        return stop(name, { reason: 'io_failed', errno: codeOf(err) })
      }
      acc.removedLinks += 1
      continue
    }
    if (!st.isDirectory()) {
      acc.refused += 1
      return stop(name, { reason: 'not_a_shell' })
    }
    const inner = await sweepDir(full, acc, fs, name)
    if (inner.stopped) {return inner}
    try {
      await fs.rmdir(full)
    } catch (err) {
      const code = codeOf(err)
      acc.refused += 1
      return stop(name, {
        reason: code === 'ENOTEMPTY' ? 'residual' : 'io_failed',
        errno: code
      })
    }
    acc.removedDirs += 1
  }
  return goOn
}
