/**
 * worker/host/worktree-deps.mjs —— D72：隔离工作树的依赖通道（建链 + 验链 + 落结论）。
 *
 * WHY：fleet 的隔离层用宿主 git worktree 给每个任务建一棵新树，而 git 只搬受版本控制的东西——
 * `node_modules` 被 .gitignore（本仓 .gitignore:15-17）挡在门外，于是新树里根本没有依赖。
 * 真机 T-116：照 agent 报告复跑 `cd plugins/fleet-console && node ../../node_modules/vitest/vitest.mjs run`
 * 直接 MODULE_NOT_FOUND；T-113/T-117 跑得起来，是因为 agent 自己建了指向主仓的 junction。
 * 也就是说「全量套件通过」这道评审闸门成立与否，此前取决于 agent 的自觉，而不是插件的能力。
 * 本模块把「补通道」和「把有没有依赖变成读得出的人可核对事实」都收进隔离层自己。
 *
 * 三条形而不动的规矩：
 * 1) **绝不动已存在的路径**：挂载点上只要有东西（指向别处的链接、或一个真实目录），都不删不覆盖，
 *    只探一次现状并如实报。删一个错方向的 junction 会连主仓的 node_modules 一起带走。
 * 2) **绝不抛穿派发链**：每一种失败都换成 `depsReady:false` + 机读 reason。走到这里 agent 已经起来了，
 *    依赖缺失该留下的是证据，不是把它伪装成 launch_failed（那会让熔断/失败统计说谎）。
 * 3) **depsReady 只认探针**：探的是「链得通之后 `<link>/vitest/package.json` 是否真可达」，不是「链接建没建成」。
 *    F-729 §2.1 把尺子从包目录加深到包内文件，量的是「包目录可达而里面缺 `package.json`」那类半截安装；
 *    链建好而主仓压根没装依赖，评审侧照样 MODULE_NOT_FOUND——那种情况下说 depsReady=true 就是撒谎。
 *
 * 平台：win32 用 junction（`fs.symlink(target, path, 'junction')`，不需要开发者模式/管理员权限，
 * 与真机 agent 手建的那条同种）；POSIX 用 symlink type 'dir'。
 *
 * 已知局限（写在这里而不是藏在 if 里）：worker 只有本地 fs。工作树若建在远端宿主（SSH / WSL /
 * paired runtime），本地 stat 打不开 ⇒ `state:'skipped'` + reason `worktree_unreachable` +
 * depsReady:false。给远端宿主补依赖通道要另一条 exec 通道，不在 D72 这一层解决。
 *
 * 另一条量出来的边界（F-728 订正，真机 T-174 事故）：`depsReady` 说的是 **Node 层解析得到依赖**，
 * 不是「`pnpm` anything 可跑」。junction 树里跑 `pnpm test` / `pnpm check:changed` 撞
 * `ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH`（它拒绝把符号链接的 node_modules 当 task-run-state 目录）
 * 只是**命令失败**，那还不是最坏的后果。最坏的是：pnpm 把工作树当项目根，把包链接**写进这条 junction
 * 背后的主仓 `node_modules`**，target 按它当时看到的 cwd 记录，于是主仓的依赖从此经过那棵一次性工作树；
 * 回收删掉工作树的那一刻，主仓 170 条包链接一起悬空（husky pre-commit 直接起不来，只能在仓库根
 * `pnpm install --offline` 重接）。污染落在主仓、发作在回收之后、现场早被删掉，事后极难归因。
 * 所以：检测用 `scanDepsLinksViaWorktree`，拦截在 `worker/surface/recycle.mjs` 的回收闸门；
 * 复现套件的口径因此是 `node <主仓>/node_modules/vitest/vitest.mjs run`，一律不经过 pnpm 生命周期。
 *
 * F-729 补上这一段链路的后半截：探针加深到「包内文件可达」（`DEP_PROBE_PACKAGE_FILE`），并且整目录
 * 链接建好却探不到时**退一档逐包补救**（`repairByPerPackageLinks`）。补救的写全部落在工作树挂载点之下，
 * 由 `isInsideMount` 逐条复核——反向写进主仓 `node_modules` 就是 §22 那 170 条悬空链接的成因。
 * 本机现证（真树，同机同命令）：工作树在 C:、主仓在 D: 时，整目录 junction 背后那条包符号链接走不通——
 * `<link>/vitest` 的 lstat 通而 stat 是 ENOENT，`<link>/vitest/package.json` 同样 ENOENT；换成实目录 +
 * 逐包链接后同一批路径全 OK，整套件因此跑得起来（实测 60 文件 / 2209 例）。
 * **机制没查清**：同样的「junction → 符号链接」两跳搬到同一卷的临时目录里是通的，差别至少与跨卷有关，
 * 具体是哪一层拒绝解析，本模块没有证据去断言——这里只按量到的结果建模，不编成因。
 * 评审侧同机 A/B 量到：整目录 junction 要「target 相对 **且** 跨卷」才透不出依赖（同一条 C:→D: 摸不到、
 * D:→D: 摸得到），所以守卫只查自己能负责的那半——补救建出的链接必须绝对实路径 + 包内文件可达（R1-b）。
 * 已知边界（本轮刻意不越）：补救只挂在 `state:'linked'` 这一支，即**本次刚建的**整目录链接。挂载点上
 * 原本有东西（worker 重启 / E6 复用同一棵树都会走到 `preexisting`）一律不碰——摘掉别人建的东西正是规矩 1
 * 要防的，所以那种坏挂载点本轮仍然只出证据不自愈，要治得另议「怎么安全认出并接手一条坏链接」。
 *
 * 顺带答疑（brief §2.2 边界 5，T-175 的 `node_modules` 为何在 09:45:55Z 变成实目录）：**不是插件代码干的**，
 * 也不是本模块的补救——本仓唯一创建工作树挂载点的代码就是本模块，而它只 `fs.symlink` 整目录、从不建实目录
 * （`scanDepsLinksViaWorktree` 与 `recycle.mjs` 都是只读/只发 git）。实目录来自**评审侧的一次手工补救**：
 * `%LOCALAPPDATA%/Temp/fleet-review/f726-r5/mk-deps-shim.cjs`（mtime 2026-12-13T09:45:51.026Z，比那条
 * birthtime 早 4 秒）干的就是 `mkdirSync('<...>/agent-T-175/node_modules')` + 逐包 `symlinkSync(...,'junction')`。
 * 评审侧已自认是他们在主会话里手动跑的（台账 §25 有全账），所以这条从「查不到」改记为「带外手工补救」。
 */

import { execFile as execFileCallback } from 'node:child_process'
import {
  existsSync as nodeExistsSync,
  promises as nodeFsPromises,
  readdirSync as nodeReaddirSync,
  readlinkSync as nodeReadlinkSync
} from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'

const defaultExecFile = promisify(execFileCallback)

/** 依赖通道的挂载点（相对工作树根）。主仓的 node_modules 就在仓库根，工作树同构镜像它。 */
export const DEP_LINK_REL = 'node_modules'

/**
 * 探针包：评审侧复跑套件用的就是 vitest（`../../node_modules/vitest/vitest.mjs`）。
 * 探它而不是探「目录非空」——目录里有半截安装同样跑不起来，而 MODULE_NOT_FOUND 恰好落在包上。
 */
export const DEP_PROBE_PACKAGE = 'vitest'

/**
 * 探针落点（相对挂载点）：F-729 §2.1 把尺子从「包目录在不在」加深到「包内那个文件可不可达」。
 * WHY：它防的是**半截安装**——包目录可达、里面的 `package.json` 却缺，只 stat 目录会把它读成 ready；
 * `package.json` 由安装器写，缺它就是没装好。本事故的检出**不归这条尺子**：#5770/#5775 是在旧浅探针下记的
 * `channel_created_probe_missing`，也就是目录那一层的 stat 就已经失败了（见文件头），治它的是 §2.2 的补救。
 * `DEP_PROBE_PACKAGE` 保留不动：那是「探哪个包」的人读口径，这一条是「探包里哪个文件」。
 */
export const DEP_PROBE_PACKAGE_FILE = `${DEP_PROBE_PACKAGE}/package.json`

/** 审计事件 kind：detail 带 taskId，fleet.why 的 listAudits({ taskId }) 读得到（main.mjs:367-370）。 */
export const DEP_CHANNEL_AUDIT_KIND = 'worktree.deps'

/**
 * `depChannel.state` 全集（评审侧照这个判读，不要猜）：
 * - `linked`      本次建链成功（`via` 说明 junction / symlink / per-package，补救结果的分叉只写在 `reason`）
 * - `preexisting` 挂载点本来就有东西：**未删未改**，结论只由探针给
 * - `skipped`     前置条件不成立（无路径 / 工作树本地打不开 / 直连 git 闸门关 / 链回自己）
 * - `failed`      主仓没有可链的源，或 symlink 自己抛错（`error` 带原始 message）
 */
export const DEP_CHANNEL_STATES = Object.freeze(['linked', 'preexisting', 'skipped', 'failed'])

const GIT_TIMEOUT_MS = 5000
const GIT_MAX_BUFFER = 64 * 1024

/**
 * 统一的「这次没依赖」返回值——四个出口共用，别让调用方按 state 各写一套判读。
 * @param {string} state @param {string} reason
 * @param {{ via?: string|null, linkPath?: string|null, target?: string|null, error?: string }} [extra]
 */
function verdict(state, reason, extra = {}) {
  return {
    depsReady: false,
    depChannel: {
      state,
      via: extra.via ?? null,
      linkPath: extra.linkPath ?? null,
      target: extra.target ?? null,
      reason,
      ...(extra.error ? { error: extra.error } : {})
    }
  }
}

/** 失败原因带上原始报错（评审要能一眼看出是 EPERM 还是 ENOENT），但绝不往上抛。 */
function errorMessage(err) {
  const message = err instanceof Error ? err.message : String(err)
  return message.slice(0, 300)
}

/**
 * 主仓工作树根（依赖通道唯一可信的源）：`git rev-parse --git-common-dir` 在链接工作树里
 * 回的是**主仓**的 `.git`，父目录即主仓根——不猜宿主的项目注册表，也不复用调用方给的常量。
 * 用 `--git-common-dir`（git 2.5+）而不是 `--path-format=absolute --git-common-dir`（2.27+）：
 * 前者在旧 git 上回相对路径，交给 path.resolve 兜住，版本面更宽。
 * @param {string} worktreePath
 * @param {{ execFile?: Function, timeoutMs?: number, maxBuffer?: number }} [options]
 * @returns {Promise<string|null>} git 报错 / 输出为空 / cwd 脏 一律 null
 */
export async function resolveDepSourceRoot(
  worktreePath,
  { execFile = defaultExecFile, timeoutMs = GIT_TIMEOUT_MS, maxBuffer = GIT_MAX_BUFFER } = {}
) {
  const cwd = typeof worktreePath === 'string' ? worktreePath.trim() : ''
  if (cwd === '' || cwd.startsWith('-')) {return null}
  try {
    // --no-optional-locks：这条读发生在 agent 正在同一棵树里干活的时候，不能去抢 index.lock。
    const result = await execFile('git', ['--no-optional-locks', 'rev-parse', '--git-common-dir'], {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true
    })
    const common = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
    if (common === '') {return null}
    const gitDir = path.isAbsolute(common) ? common : path.resolve(cwd, common)
    const root = path.dirname(gitDir)
    return path.basename(gitDir) === '.git' && root !== '' ? root : null
  } catch {
    return null
  }
}

/**
 * 探针：从工作树这一侧看 `<link>/<probeFile>` 是否真可达（stat 会顺着链接走到目标）。
 * `probeFile` 是**包内那个文件**（`DEP_PROBE_PACKAGE_FILE`）而不是包目录——F-729 §2.1：只 stat 目录量不到
 * 「包目录可达而包内文件缺」的半截安装。挂载点整条走不通同样落回 false，但那种形状由 §2.2 补救去治。
 * 任何异常（链接断了、目标没这个包、权限问题、fs 桩没这个方法）都算探不到。
 * @param {{ stat: (p: string) => Promise<unknown> }} fs
 * @param {string} linkPath
 * @param {string} probeFile
 * @returns {Promise<boolean>}
 */
async function probePackageVisible(fs, linkPath, probeFile) {
  try {
    await fs.stat(path.join(linkPath, probeFile))
    return true
  } catch {
    return false
  }
}

/**
 * 探针落点：`probePackage` 是「探哪个包」的可换口径（orca-runner 用它换 runner），
 * 换了包名照样探那个包**里面的文件**，不因此退回探目录（F-729 §3 新增覆盖点①的反例口径）。
 * @param {string} probePackage
 * @returns {string}
 */
function probeFileFor(probePackage) {
  return probePackage === DEP_PROBE_PACKAGE
    ? DEP_PROBE_PACKAGE_FILE
    : path.join(probePackage, path.basename(DEP_PROBE_PACKAGE_FILE))
}

/**
 * best-effort 认出挂载点上已有的东西是什么，只写进 `via` 供人读，**不参与任何判读**：
 * Node 对 junction 的 lstat 归类随版本变（24 报 isSymbolicLink，22 可能报 isDirectory），
 * 所以这里说 'real-dir' 也可能只是一条本层认不出的链接——真正的事实由探针给。
 * @param {{ lstat: (p: string) => Promise<{ isSymbolicLink?: () => boolean, isDirectory: () => boolean }> }} fs
 * @param {string} linkPath
 * @param {string} platform
 * @returns {Promise<string>}
 */
async function describeExistingEntry(fs, linkPath, platform) {
  try {
    const st = await fs.lstat(linkPath)
    if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) {
      return platform === 'win32' ? 'junction-or-symlink' : 'symlink'
    }
    return st.isDirectory() ? 'real-dir' : 'not-a-directory'
  } catch {
    return 'unreadable'
  }
}

/**
 * 补救的写入闸门：目标必须落在工作树挂载点**之内**（比的是路径段，不是字符串前缀）。
 * 反向往主仓 `node_modules` 写，正是 §22 那次「主仓 170 条包链接经过一次性工作树、回收即悬空」的成因，
 * 所以宁可少链一个条目，也不能让一个 `..` 或前缀邻居混过去。win32 上按 `scanPathKey` 归一
 * （反斜杠→正斜杠 + 大小写不敏感），与 F-728 扫描器同一口径。
 */
function isInsideMount(linkPath, dest, platform) {
  const base = scanPathKey(linkPath, platform)
  return base !== '' && scanPathKey(dest, platform).startsWith(`${base}/`)
}

/**
 * 只摘挂载点上那**一条**链接，绝不 recursive：真机事故就是顺着 junction 删进了主仓。
 * win32 的 junction 与 POSIX 的 dir-symlink 都由 `rmdir` 摘掉（rmdir 删的是 reparse point 本身，
 * 不会走进去）；rmdir 认不出来的再试 `unlink`。两个都失败就原样留着——本模块没有删不掉的义务。
 * 只在「这条链接是本次调用刚建的」之后调用，挂载点原本有东西的情形走不到这里（规矩 1）。
 * @returns {Promise<{dropped: boolean, error?: string}>}
 */
async function dropMountLink(fs, linkPath) {
  try {
    await fs.rmdir(linkPath)
    return { dropped: true }
  } catch (err) {
    const code = String(err?.code ?? '')
    if (code === 'ENOENT') {return { dropped: true }}
    if (!['ENOTDIR', 'EPERM', 'EISDIR'].includes(code))
      {return { dropped: false, error: errorMessage(err) }}
  }
  try {
    await fs.unlink(linkPath)
    return { dropped: true }
  } catch (err) {
    return { dropped: false, error: errorMessage(err) }
  }
}

/**
 * F-729 §2.2 补救：整目录链接建好了、深探针却探不到 ⇒ 退一档做**逐包链接**。
 *
 * WHY：#5770/#5775 就是这个情形——整目录 junction 建好，`<link>/vitest` 的 lstat 通而 stat 是 ENOENT
 * （包内文件同样 ENOENT），旧探针 stat 目录那一层就已经失败，于是只留下一条 `probe_missing` 且没有任何后续动作。
 * 换成实目录 + 逐包链接后同一批路径全 OK、整套件跑得起来；形状差异与本机的 A/B 现证见文件头，机制没查清。
 *
 * 口径：
 * - 只读主仓 `node_modules` 的顶层条目（`readdir` + `realpath`），写全部落在挂载点之下并经闸门复核。
 * - **非目录条目按原样跳过**（`.modules.yaml` / `.package-lock.json` 那类文件不复制、不链）——
 *   依赖解析要的是包目录，复制文件只会把审计数字做脏。
 * - `@scope` 建实目录再逐条链它的子包（真机那个能跑通的补链脚本就是这么做的），别的顶层条目直接链。
 * - 链到 `realpath` 而非主仓里那条符号链接：少一跳 reparse；绝对性由 R1-b 的 `findRelativeTargets` 复核。
 *
 * 不新增 `DEP_CHANNEL_STATES`：补救只是 `linked` 内部的形状差异，`via` 出现 'per-package' 供人读。
 * @param {{ readdir: Function, realpath: Function, rmdir: Function, unlink: Function,
 *   mkdir: Function, symlink: Function }} fs
 * @param {{ sourceModules: string, linkPath: string, platform: string }} args
 * @returns {Promise<{ attempted: boolean, ok: boolean, linked: number, skipped: number,
 *   made: string[], error?: string }>} `made` = 本次真正建出的链接路径（后置不变量只查这些）
 */
async function repairByPerPackageLinks(fs, { sourceModules, linkPath, platform }) {
  const linkType = platform === 'win32' ? 'junction' : 'dir'
  const EMPTY_REPAIR = { ok: false, linked: 0, skipped: 0, made: [] } // 没动手 / 半路停下的三个出口共用
  const bail = (attempted, error) => ({ ...EMPTY_REPAIR, attempted, error })
  let entries
  try {
    entries = await fs.readdir(sourceModules, { withFileTypes: true })
  } catch (err) {
    return bail(false, errorMessage(err))
  }

  const dropped = await dropMountLink(fs, linkPath)
  if (!dropped.dropped) {return bail(true, dropped.error)}
  try {
    await fs.mkdir(linkPath, { recursive: true })
  } catch (err) {
    return bail(true, errorMessage(err))
  }

  let linked = 0
  let skipped = 0
  /** @type {string[]} */
  const made = []
  /** 一条同名链接：路径不过闸门就放弃，realpath 解析不到（悬空）也放弃，都不算本层失败。 */
  const linkOne = async (source, rel) => {
    const dest = path.join(linkPath, rel)
    if (!isInsideMount(linkPath, dest, platform)) {
      skipped += 1
      return
    }
    let real = null
    try {
      real = await fs.realpath(source)
    } catch {
      real = null
    }
    if (real === null) {
      skipped += 1
      return
    }
    try {
      await fs.symlink(real, dest, linkType)
      linked += 1
      made.push(dest)
    } catch {
      skipped += 1
    }
  }

  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = typeof entry?.name === 'string' ? entry.name : ''
    if (name === '' || name === '.' || name === '..') {
      skipped += 1
      continue
    }
    const abs = path.join(sourceModules, name)
    const isLink = entry?.isSymbolicLink?.() === true
    if (!isLink && entry?.isDirectory?.() !== true) {
      skipped += 1 // 非目录条目：跳过，不复制（见函数头口径）
      continue
    }
    if (!isLink && name.startsWith('@')) {
      try {
        await fs.mkdir(path.join(linkPath, name), { recursive: true })
        const children = await fs.readdir(abs, { withFileTypes: true })
        for (const child of Array.isArray(children) ? children : []) {
          const childName = typeof child?.name === 'string' ? child.name : ''
          if (childName === '') {continue}
          await linkOne(path.join(abs, childName), `${name}/${childName}`)
        }
      } catch {
        skipped += 1 // 这一个 scope 链不动，别的条目照链
      }
      continue
    }
    await linkOne(abs, name)
  }
  return { attempted: true, ok: linked > 0, linked, skipped, made }
}

/**
 * R1-b 后置不变量：本次建出的链接 target **必须**是绝对路径。绊线而非主判据——补救链的是 `realpath`，正常
 * 永远为真。它防「部分补救骗过深探针」：一条 target 写成相对就多一跳 reparse，而 vitest 那条照样可达
 * ⇒ 探针翻成 visible、`.ts`/`.tsx` 照旧跑不动。只查本次建出的（主仓 686 条相对链接是既成事实）；桩没有
 * `readlink` 就当没查过——宁可漏报，不臆造一次没发生过的失败。
 * @param {{ readlink?: Function }} fs
 * @param {string[]} made
 * @returns {Promise<string[]>} target 写成相对的那些链接（空集 = 通过）
 */
async function findRelativeTargets(fs, made) {
  if (typeof fs.readlink !== 'function') {return []}
  const relative = []
  for (const dest of made) {
    let target = null
    try {
      target = await fs.readlink(dest)
    } catch {
      continue
    }
    if (typeof target === 'string' && target !== '' && !path.isAbsolute(target)) {relative.push(dest)}
  }
  return relative
}

const DEP_CENSUS_SKIP_NAMES =
  '.bin .modules.yaml .package-lock.json .cache .pnpm .vite .vite-temp .vitest-cache .pnpm-task-run-state-v1'
export const DEP_CENSUS_SKIP_ENTRIES = new Set(DEP_CENSUS_SKIP_NAMES.split(' '))

/**
 * F-732 §3.1 逐包普查（**纯读**）：lstat 分类、顶层 `@scope` 只下钻一层、跳过 `DEP_CENSUS_SKIP_ENTRIES`
 * （pnpm / vite 状态目录——真机那 6 条假 `missing` 全来自这里）、悬空链接单独进 `dangling` 不并进
 * `missing`（异步 fs 没有 existsSync：stat 抛错就是「从这里已经到不了」）；缺 lstat/stat/readdir ⇒ 全 0。
 * **WHY 只出数不翻闸（§4）**：口径差一点就会把能跑的树判成没依赖，而 `depsReady:false` 直接挡在派发前。
 */
export async function censusPackages(fs, modulesDir, opts = {}) {
  if (!fs?.lstat || !fs?.stat || !fs?.readdir)
    {return { total: 0, missing: 0, dangling: 0, sample: [], ms: 0, unsupported: true }}
  const { skip = DEP_CENSUS_SKIP_ENTRIES, maxSamples = 3 } = opts
  const started = Date.now()
  const out = { total: 0, missing: 0, dangling: 0, sample: [] }
  const countPackage = async (full, rel) => {
    out.total += 1
    if ((await fs.stat(path.join(full, 'package.json')).catch(() => null)) !== null) {return}
    out.missing += 1
    if (out.sample.length < maxSamples) {out.sample.push(rel)}
  }
  const walk = async (dir, depth, prefix) => {
    const listed = await fs.readdir(dir).catch(() => [])
    for (const raw of Array.isArray(listed) ? listed : []) {
      const name = typeof raw === 'string' ? raw : String(raw?.name ?? '')
      if (name === '' || skip.has(name)) {continue}
      const full = path.join(dir, name)
      const st = await fs.lstat(full).catch(() => null)
      if (st?.isSymbolicLink?.() === true) {
        if ((await fs.stat(full).catch(() => null)) === null) {out.dangling += 1}
        else {await countPackage(full, prefix + name)}
      } else if (st?.isDirectory?.() === true) {
        if (depth === 1 || !name.startsWith('@')) {await countPackage(full, prefix + name)}
        else {await walk(full, 1, `${name}/`)} // 只钻一层：再往里（@a/@b/x）就不是包了
      }
    }
  }
  await walk(modulesDir, 0, '')
  return { ...out, ms: Date.now() - started }
}

async function censusFields(fs, modulesDir) {
  const { total, missing, dangling, ms, unsupported } = await censusPackages(fs, modulesDir)
  const detail = { pkgTotal: total, pkgMissing: missing, pkgDangling: dangling, pkgCensusMs: ms }
  return unsupported ? { ...detail, pkgCensusUnsupported: true } : detail
}

/**
 * 给一棵已经建好的工作树补依赖通道，并给出可读出的依赖事实。
 *
 * 调用点在 runner 的两个底座出口（workspace.create 回查到 worktreePath 之后、起 agent 终端之前/之后
 * 都无所谓——通道只碰文件系统，不碰宿主）。返回 `{ depsReady, depChannel }`：
 * 前者是给闸门用的布尔，后者是 `{ state, via, linkPath, target, reason, error? }` 的完整结论。
 *
 * **本函数不抛错**（含 fs/execFile 抛错），这是调用方敢把它接进派发链的前提。
 * @param {string} worktreePath 工作树绝对路径（workspace.list 回查的真实值）
 * @param {{ fs?: { stat: Function, lstat: Function, symlink: Function,
 *   readdir?: Function, realpath?: Function, rmdir?: Function, unlink?: Function,
 *   mkdir?: Function, readlink?: Function },
 *   execFile?: Function, directGit?: { isEnabled: () => Promise<boolean> },
 *   platform?: string, probePackage?: string, timeoutMs?: number, maxBuffer?: number }} [options]
 * @returns {Promise<{ depsReady: boolean,
 *   depChannel: { state: string, via: string|null, linkPath: string|null, target: string|null,
 *     reason: string, error?: string } }>}
 */
export async function ensureWorktreeDependencyChannel(worktreePath, options = {}) {
  const {
    fs = nodeFsPromises,
    execFile = defaultExecFile,
    directGit = defaultDirectGitPolicy,
    platform = process.platform,
    probePackage = DEP_PROBE_PACKAGE,
    timeoutMs = GIT_TIMEOUT_MS,
    maxBuffer = GIT_MAX_BUFFER
  } = options

  const root = typeof worktreePath === 'string' ? worktreePath.trim() : ''
  if (root === '') {return verdict('skipped', 'worktree_path_missing')}
  const linkPath = path.join(root, DEP_LINK_REL)
  const probeFile = probeFileFor(probePackage)

  // 工作树得先在本地文件系统里摸得到：远端宿主 / 已被回收的树，什么都不做。
  try {
    const st = await fs.stat(root)
    if (!st.isDirectory()) {return verdict('skipped', 'worktree_not_a_directory', { linkPath })}
  } catch (err) {
    return verdict('skipped', 'worktree_unreachable', { linkPath, error: errorMessage(err) })
  }

  // 直连 git 闸门（PRD §4）：找主仓要 spawn 一次 git，关闸时连 spawn 都不该发生。
  if (!(await directGit.isEnabled())) {
    return verdict('skipped', 'direct_git_gate_closed', { linkPath })
  }

  const sourceRoot = await resolveDepSourceRoot(root, { execFile, timeoutMs, maxBuffer })
  if (sourceRoot === null) {return verdict('skipped', 'repo_root_unresolved', { linkPath })}
  const target = path.join(sourceRoot, DEP_LINK_REL)
  // 主仓就是工作树本身（宿主在项目主检出里直接开 run）：链自己 = 环，什么都不建，只探现状。
  if (path.resolve(target) === path.resolve(linkPath)) {
    const depsReady = await probePackageVisible(fs, linkPath, probeFile)
    return {
      depsReady,
      depChannel: {
        state: 'skipped',
        via: null,
        linkPath,
        target,
        reason: depsReady ? 'link_is_source_probe_visible' : 'link_is_source_probe_missing',
        ...(await censusFields(fs, linkPath))
      }
    }
  }

  // 主仓自己没装依赖：没有源可链，这不是本层的失败模式，但结论一样是「没依赖」。
  try {
    const src = await fs.stat(target)
    if (!src.isDirectory()) {return verdict('failed', 'source_not_a_directory', { linkPath, target })}
  } catch (err) {
    return verdict('failed', 'source_missing', { linkPath, target, error: errorMessage(err) })
  }

  // 挂载点已有东西 ⇒ 不删不覆盖（规矩 1），只探现状。
  let existing = null
  try {
    existing = await fs.lstat(linkPath)
  } catch {
    existing = null
  }
  if (existing) {
    const via = await describeExistingEntry(fs, linkPath, platform)
    const depsReady = await probePackageVisible(fs, linkPath, probeFile)
    return {
      depsReady,
      depChannel: {
        state: 'preexisting',
        via,
        linkPath,
        target,
        reason: depsReady ? 'left_untouched_probe_visible' : 'left_untouched_probe_missing',
        ...(await censusFields(fs, linkPath))
      }
    }
  }

  const linkType = platform === 'win32' ? 'junction' : 'dir'
  try {
    await fs.symlink(target, linkPath, linkType)
  } catch (err) {
    return verdict('failed', 'symlink_failed', {
      linkPath,
      target,
      error: errorMessage(err)
    })
  }
  const via = platform === 'win32' ? 'junction' : 'symlink'
  const depsReady = await probePackageVisible(fs, linkPath, probeFile)
  if (depsReady) {
    return {
      depsReady,
      depChannel: {
        state: 'linked',
        via,
        linkPath,
        target,
        reason: 'channel_created_probe_visible',
        ...(await censusFields(fs, linkPath))
      }
    }
  }

  // 整目录链接建好却探不到 ⇒ 就地退一档逐包补救（F-729 §2.2）。写只落在挂载点之下，由 isInsideMount 复核。
  const repair = await repairByPerPackageLinks(fs, { sourceModules: target, linkPath, platform })
  if (!repair.ok) {
    // 一条都没链上（读不到主仓顶层、摘不掉自己那条链接、注入的 fs 没这套 API）⇒ 形状没变过，
    // 结论也就不能变：照旧报建链后探不到，只把失败原因补成一行人读的 error。
    return verdict('linked', 'channel_created_probe_missing', {
      via,
      linkPath,
      target,
      ...(repair.error ? { error: repair.error } : {})
    })
  }
  const repairedProbe = await probePackageVisible(fs, linkPath, probeFile)
  // 复检之外再加一道 R1-b：本次建出的链接里有相对 target ⇒ 当场判补救未成功，别让半截自愈顶着 visible 出门。
  const relative = await findRelativeTargets(fs, repair.made)
  const repairedOk = repairedProbe && relative.length === 0
  return {
    depsReady: repairedOk,
    depChannel: {
      state: 'linked',
      via: 'per-package',
      linkPath,
      target,
      reason:
        relative.length > 0
          ? 'channel_repaired_relative_target'
          : repairedProbe
            ? 'channel_repaired_probe_visible'
            : 'channel_repaired_probe_missing',
      linked: repair.linked,
      skipped: repair.skipped,
      ...(await censusFields(fs, linkPath)),
      ...(relative.length > 0
        ? { error: `${relative.length} 条链接的 target 是相对写法（首条 ${relative[0]}）` }
        : {})
    }
  }
}

/** 扫描样本上限：几百条悬空链接不该把审计 detail 撑爆——计数是判据，样本只是给人看的证词。 */
export const DEP_SCAN_SAMPLE_MAX = 8

/**
 * 比对用的路径键：反斜杠→正斜杠、去尾斜杠，Windows 上大小写不敏感。
 * 与 `surface/recycle-contract.mjs` 的 `recyclePathKey` 同口径，但这里**不 import 它**——那是 surface 层，
 * 回收面已经 import 本模块，反手依赖会把 host → surface 的环建起来。
 */
function scanPathKey(value, platform) {
  const normalized =
    typeof value === 'string' ? value.trim().replace(/\\/g, '/').replace(/\/+$/, '') : ''
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

const defaultSyncFs = {
  readdirSync: nodeReaddirSync,
  readlinkSync: nodeReadlinkSync,
  existsSync: nodeExistsSync
}

/**
 * F-728：数一数主仓 `node_modules` 里有多少条包链接**经过**某棵工作树——删掉那棵树就是把主仓的
 * 依赖图一起删掉（成因见文件头）。只读、不抛、跨平台。
 *
 * 判据读的是 target **字符串**（`<worktree>/node_modules` 前缀），不是 lstat 的链接类型：win32 的
 * junction 与 POSIX 的 symlink 在 Node 里归类随版本变（见 `describeExistingEntry`），而 pnpm 写坏的
 * target 串本身才是事实。相对 target 先按链接所在目录展开再比（主仓自己的 store 链接因此不会误报）。
 *
 * 覆盖范围 = 顶层 + scoped 目录一层（真机 170 条就落在这两处）。`.pnpm` / `.bin` 是真实目录，
 * 钻进去是几千次 readdir，本单不钻。
 *
 * **本函数不抛错**（与 `ensureWorktreeDependencyChannel` 同一条纪律）：目录读不到、权限、单条
 * readlink 失败，一律换成计数与 `samples` 里的一行原因。调用方是回收闸门，它没有资格因为探针而红。
 * @param {string} mainModulesDir 主仓 node_modules 绝对路径（`topology.mainPath` + `DEP_LINK_REL`）
 * @param {string} worktreeDir 将要被删除的工作树绝对路径
 * @param {{ fs?: { readdirSync: Function, readlinkSync: Function, existsSync: Function },
 *   platform?: string, maxSamples?: number }} [options] fs/platform 只为把用例钉在同一套判据上
 *   （POSIX 的 CI 也要能量到 win32 的大小写口径），生产走真实 node:fs 与 process.platform
 * @returns {{ total: number, viaWorktree: number, dangling: number, samples: string[] }}
 *   `total` 探到的链接条目数，`viaWorktree` 其中经过该工作树的条数，`dangling` 是这些条里当前
 *   已经解析不到的条数（事故现场的形状是 `dangling === viaWorktree`），`samples` 是样本路径 / 原因行
 */
export function scanDepsLinksViaWorktree(mainModulesDir, worktreeDir, options = {}) {
  const {
    fs = defaultSyncFs,
    platform = process.platform,
    maxSamples = DEP_SCAN_SAMPLE_MAX
  } = options
  const out = { total: 0, viaWorktree: 0, dangling: 0, samples: [] }
  const sample = (line) => {
    if (out.samples.length < maxSamples) {out.samples.push(line)}
  }

  const viaPrefix = scanPathKey(`${scanPathKey(worktreeDir, platform)}/${DEP_LINK_REL}`, platform)
  const modulesKey = scanPathKey(mainModulesDir, platform)
  if (viaPrefix === `${DEP_LINK_REL}` || viaPrefix === '' || modulesKey === '') {
    sample('scan_skipped:missing_argument')
    return out
  }

  /** 单条链接：target 经过工作树就记账，顺手判它现在还可不可解析。 */
  const checkLink = (dir, name) => {
    const link = path.join(dir, name)
    out.total += 1
    let target
    try {
      target = fs.readlinkSync(link)
    } catch {
      sample(`readlink_failed:${link}`)
      return
    }
    const resolved =
      typeof target === 'string' && path.isAbsolute(target)
        ? target
        : path.resolve(dir, typeof target === 'string' ? target : '')
    const key = scanPathKey(resolved, platform)
    if (key !== viaPrefix && !key.startsWith(`${viaPrefix}/`)) {return}
    out.viaWorktree += 1
    // existsSync 顺链走目标：解析不到 = 悬空。它自己抛（路径过长 / 权限）也按解析不到算，
    // 「悬空」在这里的意思就是「从这里已经到不了」，而不是「确证 ENOENT」。
    let reachable = false
    try {
      reachable = fs.existsSync(link) === true
    } catch {
      reachable = false
    }
    if (!reachable) {out.dangling += 1}
    sample(link)
  }

  const scanDir = (dir, depth) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      const code = String(err?.code ?? 'error').toLowerCase()
      sample(`${depth === 0 ? 'main_modules' : 'scoped'}_${code}:${dir}`)
      return
    }
    for (const entry of Array.isArray(entries) ? entries : []) {
      const name = typeof entry?.name === 'string' ? entry.name : ''
      if (name === '') {continue}
      const full = path.join(dir, name)
      // 真机形状：链接条目 = 包，`@scope` 真实目录 = 再一层链接。别的真实目录一律不钻。
      if (entry.isSymbolicLink?.() === true) {checkLink(dir, name)}
      else if (depth === 0 && name.startsWith('@') && entry.isDirectory?.() === true) {
        scanDir(full, 1)
      }
    }
  }

  scanDir(mainModulesDir, 0)
  return out
}
