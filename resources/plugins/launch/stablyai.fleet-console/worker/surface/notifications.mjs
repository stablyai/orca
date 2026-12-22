/**
 * F-507 桌面通知（worker → notifications.show）。
 *
 * 宿主事实（orca src 证据）：
 * - host call `notifications.show`，params `{ title, body? }`，result `{ delivered: boolean }`；
 *   capability `notifications:show`（manifest 已声明）、host API 1.0、surfaces 全开放
 *   （shared/plugins/workers/plugin-host-api.ts:144-152、
 *   main/plugins/workers/host-api/plugin-host-method-bindings.ts:214）。
 * - 桌面通知可能被系统/宿主节流或拒投（delivered:false），这不是错误，不做补发。
 *
 * 触发三类（每任务每类一次）：
 * 1. wait_review —— 任务进「待评审」；
 * 2. needs_you  —— TaskView.needsYou 非空（pending_approval 待批准 / paused 熔断暂停，
 *    observer needsYouFor 的口径，worker/observer/observer.mjs:184-188）；
 * 3. failed     —— 进 failed 终态（驳回/超时收尾/调度失败都汇到这里）。
 * 另有两类宿主门禁事件（HOST_ISSUE_KINDS，全插件一条、不是每任务一条）：见下方
 * 「宿主门禁事故通知」——真机缺陷 D5：改 manifest 后宿主按 consent_required 拒掉插件的所有
 * 宿主调用，看板/观察者/派发静默全废，用户侧只有审计里一行。
 *
 * 去重语义（2026-12-08 真机订正）：**必须跨进程/跨 activate 存活**。原先只靠内存 Set，理由是
 * 「storage 里塞去重表会让每次 poll 都写 KV，噪音大于收益」——真机证伪了这个取舍：本机
 * `audit.kind='notify.sent'` 以每 20 秒一整轮（当时 19 条告警态任务）的节奏重复落库，
 * 说明 worker 的 activate 会随宿主唤醒/回收反复执行，内存 Set 每轮清零，同一任务的同一类告警
 * 被一遍遍推给用户（刷屏）。改为把去重 key 落到 store 的 kv（键 `notify.seen`）：
 * - **只在真发出一条通知时写一次**（不是每 poll 都写），噪音上界等于通知条数；
 * - 首次 check 异步 load 一次并合并，load 失败退回内存语义（宁可多推，不可漏推）；
 * - 表长上限 `SEEN_MAX`（超出截断保留最新），防 KV 无限增长。
 * 代价如实：同一任务同类告警此后只提醒一次，哪怕它 failed→queued→failed 绕回来也不重推——
 * 这是「每任务每类一次」的字面口径；若宿主 KV 不可用则退化为旧的内存行为。
 *

 * 失败静默：notifications.show 抛错（能力未批 / 宿主无窗口 unavailable / 超时）一律吞掉并
 * 计数，绝不把错误漏给 observer 的 post 链路或状态机。
 *
 * 可观测性（F-507 真机取证口径）：宿主返回 `{ delivered: boolean }`——桌面通知会被系统/宿主
 * 节流，`delivered:false` 不是错误但意味着用户没看到。发出去与抛错两条路都回调 `onSent`
 * （main.mjs 接 store.appendAudit('notify.sent')），否则线上永远无法证明通知真的发过。
 */

/** 三类事件的类别名（去重 key 的组成部分，测试钉死）。 */
export const NOTIFY_KINDS = Object.freeze(['wait_review', 'needs_you', 'failed'])

/** needsYou.kind → 人话短语（未知 kind 走兜底）。 */
const NEEDS_YOU_PHRASES = {
  approve: '等待批准派发',
  paused: '已暂停（熔断/人工），答复后可续跑',
  timeout: '超时收尾，等你处理'
}

/**
 * 单任务当前应触发的通知（纯函数；无告警返回 null）。
 * 互斥口径：一条任务同一时刻只会命中一类（状态机使然：wait_review / needs_you 状态 /
 * failed 三个状态集合不相交），所以返回数组里最多一条。
 * @param {object|null|undefined} task TaskView
 * @returns {{ key: string, kind: string, title: string, body: string }|null}
 */
export function notificationFor(task) {
  const id = String(task?.id ?? '')
  if (id === '') {return null}
  const title = typeof task?.title === 'string' && task.title !== '' ? task.title : id
  if (task.status === 'failed') {
    return {
      key: `${id}:failed`,
      kind: 'failed',
      title: `Fleet：${id} 失败`,
      body: `「${title}」进入 failed 终态，可在作战地图带答复重跑。`
    }
  }
  if (task.status === 'wait_review') {
    return {
      key: `${id}:wait_review`,
      kind: 'wait_review',
      title: `Fleet：${id} 待评审`,
      body: `「${title}」已完成待评审，去作战地图通过或驳回。`
    }
  }
  const needsYou = task.needsYou
  if (needsYou !== null && typeof needsYou === 'object') {
    const kind = typeof needsYou.kind === 'string' ? needsYou.kind : ''
    const phrase = NEEDS_YOU_PHRASES[kind] ?? '需要人工处理'
    const question =
      typeof needsYou.question === 'string' && needsYou.question !== ''
        ? `（${needsYou.question}）`
        : ''
    return {
      key: `${id}:needs_you`,
      kind: 'needs_you',
      title: `Fleet：${id} 需要你`,
      body: `「${title}」${phrase}${question}。`
    }
  }
  return null
}

/**
 * 去重表的 KV 键与长度上限（超出保留最新，防 KV 无限增长）。
 * 落 KV 的理由见文件头「去重语义」：真机证伪了纯内存去重——activate 随宿主唤醒重复执行，
 * 同一告警每 poll 重放一次（审计里表现为每 20 秒一整轮 notify.sent）。
 */
export const NOTIFY_SEEN_KV_KEY = 'notify.seen'
export const NOTIFY_SEEN_MAX = 500

/**
 * # 宿主门禁事故通知（真机缺陷 D5 的可见性）
 *
 * observer 把 `consent_required` / `capability_denied` / `not_permitted`（宿主门禁的三个权限码，
 * 见 worker/observer/observer.mjs 的 HOST_DENIAL_CODES 与 orca plugin-capability-gate.ts:21-70）
 * 投影成 `snapshot.hostIssue`。这类失败期间看板/观察者/派发全废，必须让人看见，但它**不是任务失败**，
 * 文案里点名「宿主侧动作 + 怎么放行」。
 *
 * 去重复用同一张 `notify.seen` 表（不新增 KV 键、不加迁移）：
 * - 事故条：key = `host:<code>:<since>`（since 取 observer 首次检出时刻的 ISO），一次事故一条；
 * - 恢复条：key = `host:<code>:<since>:recovered`。
 * `since` 进 key 的意义：恢复后新一轮事故天然拿到新 key，不需要「清表」这种跨进程易失的操作；
 * 表长仍受 NOTIFY_SEEN_MAX 截断。
 *
 * 投递策略与三类任务通知**故意不同**（先记账 vs 成事再记账）：consent_required 是按方法逐个过闸的，
 * 宿主拒了 workspace.list 也就同样拒 notifications.show / statusBar.update。若沿用「先记账后发送」，
 * 这条唯一能说明「插件失能」的通知会在窗口里被失败烧掉，恢复后永远补不上。所以：
 * - 事故条只在**宿主收下**（notify 没抛）时才记 seen，抛错则留待重试，每次事故最多
 *   HOST_ISSUE_MAX_ATTEMPTS 次（每 poll 一次，10s 节拍，够不着刷屏的量级）；
 * - 事故恢复（快照里 hostIssue 字段消失）时，若事故条一次都没送达，补一条「曾失效 N 分钟」的恢复条
 *   ——这是 consent 场景下用户唯一能看到的信号；事故条已送达则不补（状态栏收回即完成告知）；
 * - 两次宿主通知之间还有 HOST_NOTIFY_COOLDOWN_MS 的进程内冷却，防授权反复 flap 刷屏
 *   （内存态：worker 重启即清零，此时 KV 里的事故 key 仍挡同一 since 的重复）。
 */
export const HOST_ISSUE_KINDS = Object.freeze(['host_issue', 'host_recovered'])
export const HOST_ISSUE_MAX_ATTEMPTS = 3
export const HOST_NOTIFY_COOLDOWN_MS = 10 * 60_000
/** 宿主事故去重 key 的前缀（同时用作「这条 key 属宿主类」的判据）。 */
export const HOST_ISSUE_KEY_PREFIX = 'host:'

/** 宿主通知的 title ≤120 / body ≤1000（notifications.show 的 schema，见 worker/host/orca-host.mjs 表）。 */
const HOST_TITLE_MAX = 120
const HOST_BODY_MAX = 1000

const HOST_ISSUE_TITLES = {
  consent_required: 'Fleet：插件宿主授权失效',
  capability_denied: 'Fleet：插件能力未授权',
  not_permitted: 'Fleet：宿主调用不被允许'
}

const HOST_ISSUE_PHRASES = {
  consent_required: '宿主认为本插件未启用或授权指纹已过期（改过 orca-plugin.json 后最常见）',
  capability_denied: '插件要用的 capability 没有被批准（声明与批准不同步）',
  not_permitted: '该宿主方法对本 surface 不开放，或属 proposed 仅 dev 插件可用'
}

/** 统一的放行指引：明确这是宿主侧动作，不是任务失败。 */
const HOST_REMEDY =
  '这是宿主侧的授权动作，不是任务失败：请执行 orca plugin enable <插件key> --approve 重新放行，' +
  '或在看板「插件」设置里重新批准。'

const HOST_BLURB = '期间看板数据、观察者投影与任务派发都会静默失效。'

const clampText = (text, max) => String(text ?? '').slice(0, max)

/** 分钟数（向上取整，至少 1）：宿主事故的中断时长口径。 */
function elapsedMinutes(sinceMs, nowMs) {
  if (!Number.isFinite(sinceMs)) {return null}
  return Math.max(1, Math.ceil(Math.max(0, nowMs - sinceMs) / 60_000))
}

/**
 * 快照里的宿主门禁事故（纯函数；缺字段/形状不对返回 null）。
 * @param {object|null|undefined} snapshot
 * @returns {{ code: string, since: string, message: string }|null}
 */
export function snapshotHostIssue(snapshot) {
  const issue = snapshot?.hostIssue
  if (issue === null || typeof issue !== 'object') {return null}
  const code = typeof issue.code === 'string' && issue.code !== '' ? issue.code : ''
  const since = typeof issue.since === 'string' && issue.since !== '' ? issue.since : ''
  if (code === '' || since === '') {return null}
  return { code, since, message: typeof issue.message === 'string' ? issue.message : '' }
}

/**
 * 事故条通知（纯函数；无事故返回 null）。key 含 since → 一次事故一条，恢复后再犯是新一条。
 * @param {object|null|undefined} snapshot
 * @returns {{ key: string, kind: string, title: string, body: string }|null}
 */
export function hostIssueNotification(snapshot) {
  const issue = snapshotHostIssue(snapshot)
  if (issue === null) {return null}
  const title = HOST_ISSUE_TITLES[issue.code] ?? 'Fleet：宿主调用被拒'
  const phrase = HOST_ISSUE_PHRASES[issue.code] ?? `宿主以 ${issue.code} 拒绝了插件的调用`
  const tail = issue.message === '' ? '' : ` 宿主原文：${issue.message}`
  const body = `Orca 拒了本插件的宿主调用（${issue.code}）：${phrase}。${HOST_BLURB}${HOST_REMEDY}${tail}`
  return {
    key: `${HOST_ISSUE_KEY_PREFIX}${issue.code}:${issue.since}`,
    kind: 'host_issue',
    title: clampText(title, HOST_TITLE_MAX),
    body: clampText(body, HOST_BODY_MAX)
  }
}

/**
 * 恢复条通知（纯函数）：仅在事故条一次都没送达时补发，告诉用户「刚才那 N 分钟插件是瞎的」。
 * @param {{ code: string, since: string, suppressed?: number }} pending 事故内存态
 * @param {number} nowMs 当前时钟
 * @returns {{ key: string, kind: string, title: string, body: string }}
 */
export function hostRecoveredNotification(pending, nowMs) {
  const sinceMs = Date.parse(pending.since)
  const minutes = elapsedMinutes(sinceMs, nowMs)
  const span = minutes === null ? pending.since : `约 ${minutes} 分钟`
  const suppressed =
    pending.suppressed > 0
      ? `期间有 ${pending.suppressed} 条任务告警没能送达，请去作战地图核对。`
      : '任务状态在那段时间不会被刷新，恢复后会自动补上。'
  return {
    key: `${HOST_ISSUE_KEY_PREFIX}${pending.code}:${pending.since}:recovered`,
    kind: 'host_recovered',
    title: clampText(`Fleet：宿主授权已恢复（中断 ${span}）`, HOST_TITLE_MAX),
    body: clampText(
      `fleet-console 的宿主调用自 ${pending.since} 起被拒（${pending.code}），${span}后恢复正常。` +
        `${suppressed}反复出现请核对 orca-plugin.json 的 capabilities 声明，并用 ${HOST_REMEDY}`,
      HOST_BODY_MAX
    )
  }
}

/**
 * 通知同步器：check(snapshot) 对每条任务算一次 notificationFor，未发过的发 notifications.show。
 * 任务通知先记账后发送（发送失败也不重试）：宁可少一条通知，不可因宿主抖动刷屏。
 * 宿主门禁事故通知相反：见文件头「宿主门禁事故通知」（成事才记账 + 恢复补一条）。
 * @param {{ notify: ((title: string, body: string) => Promise<unknown>)|null,
 *   onSent?: ((info: { kind: string, title: string, delivered: boolean|null, error?: string }) => unknown)|null,
 *   persist?: {{ load: () => Promise<unknown>, save: (keys: string[]) => unknown }|null },
 *   now?: () => number }} deps
 *   notify = host 调用封装（main.mjs 注入；null = 宿主不可用，check 恒 no-op）。
 *   onSent = 每条通知的落地回调（成功带 delivered，抛错带 error）；自身异常一律吞掉，
 *   记账挂了不能把通知链路搞崩。
 *   persist = 去重表持久化通道（main.mjs 接 store.kvGet/kvSet）。缺省时退回内存语义；
 *   只在真发出通知时写一次，load 失败按空表继续（宁可多推一次，不可因为记账坏掉而不推）。
 *   now = 时钟（宿主事故冷却与「中断几分钟」用），默认 Date.now，测试可注入。
 */
export function createNotificationSync({ notify, onSent, persist, now = Date.now }) {
  /** @type {Set<string>} 已通知的 taskId:kind（任务类）/ host:<code>:<since>（宿主类） */
  const seen = new Set()
  /** 宿主事故/恢复条的在飞登记（键同 seen 的宿主类 key）。同一 key 投递未结束时，并发 check
   * 必须视为已处理、直接返回——否则 deliver 的 await 让出期间会有多个 check 同时通过 seen 判定，
   * 一次事故连发多条（真机缺陷 D26）。投递结束（成功或失败）后务必清掉，否则失败会锁死重试。 */
  const inFlight = new Set()
  const kv =
    persist !== null &&
    typeof persist === 'object' &&
    typeof persist.load === 'function' &&
    typeof persist.save === 'function'
      ? persist
      : null
  let loaded = kv === null
  let errors = 0
  /** @type {{ code: string, since: string, attempts: number, delivered: boolean, suppressed: number }|null}
   * 进行中的宿主事故（内存态：只用来决定恢复时要不要补那条兜底通知）。 */
  let pendingHost = null
  /** 上一条宿主类通知的时刻（进程内冷却，防 flap）。 */
  let lastHostNoticeAt = 0

  /** 首次 check 时把 KV 里的历史 key 合并进来（只 load 一次）。 */
  async function ensureLoaded() {
    if (loaded) {return}
    loaded = true
    try {
      const raw = await kv.load()
      if (Array.isArray(raw)) {
        for (const key of raw) {
          if (typeof key === 'string' && key !== '') {seen.add(key)}
        }
      }
    } catch {
      /* KV 读不到就当没有历史：最坏是多推一条，不影响链路 */
    }
  }

  /** 发过通知才落表（截断保留最新），写失败静默。 */
  async function flush() {
    if (kv === null) {return}
    try {
      await kv.save([...seen].slice(-NOTIFY_SEEN_MAX))
    } catch {
      /* 记账失败不影响通知链路 */
    }
  }

  /** 回调本身不参与业务：包一层吞错。 */
  async function report(info) {
    if (typeof onSent !== 'function') {return}
    try {
      await onSent(info)
    } catch {
      /* 记账失败不影响通知链路 */
    }
  }

  /**
   * 发一条通知：返回 true = 宿主收下了（没抛错）。记账与 onSent 由调用方决定时机。
   * 失败一律吞掉并计入 errors（展示面绝不允许把错误漏回 poll 链路）。
   * @param {{ kind: string, title: string, body: string }} item
   * @returns {Promise<boolean>}
   */
  async function deliver(item) {
    try {
      const result = await notify(item.title, item.body)
      const delivered =
        result !== null && typeof result === 'object' && typeof result.delivered === 'boolean'
          ? result.delivered
          : null
      await report({ kind: item.kind, title: item.title, delivered })
      return true
    } catch (error) {
      errors += 1
      await report({
        kind: item.kind,
        title: item.title,
        delivered: null,
        error: String(error?.message ?? error).slice(0, 300)
      })
      return false
    }
  }

  /** 宿主类通知的进程内冷却（防授权反复 flap 刷屏）。 */
  function hostNoticeAllowed() {
    return now() - lastHostNoticeAt >= HOST_NOTIFY_COOLDOWN_MS
  }

  /**
   * 宿主门禁事故条 / 恢复条。见文件头：事故条「成事才记账」（宿主连 notifications.show 一起拒时
   * 留待重试，每次事故最多 HOST_ISSUE_MAX_ATTEMPTS 次）；恢复时若一次都没送达，补一条中断时长。
   * @param {object|null|undefined} snapshot
   * @returns {Promise<{ kind: string, title: string }|null>} 本次实际发出的（无则 null）
   */
  async function checkHostIssue(snapshot) {
    const issue = snapshotHostIssue(snapshot)
    if (issue !== null) {
      if (
        pendingHost === null ||
        pendingHost.code !== issue.code ||
        pendingHost.since !== issue.since
      ) {
        pendingHost = {
          code: issue.code,
          since: issue.since,
          attempts: 0,
          delivered: false,
          suppressed: 0
        }
      }
      const pending = pendingHost
      const item = hostIssueNotification(snapshot)
      if (item === null) {return null}
      // KV 里已有同一起事故的 key = 上个进程已经告诉过用户，别再打扰。
      if (seen.has(item.key)) {
        pending.delivered = true
        return null
      }
      // 在飞登记（D26）：同一 key 已有一条投递尚未结束 → 并发 check 视为已处理，绝不重复投递。
      if (inFlight.has(item.key)) {return null}
      if (pending.attempts >= HOST_ISSUE_MAX_ATTEMPTS || !hostNoticeAllowed()) {return null}
      // 同步段：计一次尝试 + 占在飞标记必须一口气完成（其间无 await），否则并发 check 会在
      // deliver 让出执行权期间同时通过上面的判定、重复投递，或各自把 attempts 归零绕开上限。
      pending.attempts += 1
      inFlight.add(item.key)
      let delivered = false
      try {
        delivered = await deliver(item)
      } finally {
        inFlight.delete(item.key) // 成败都清在飞：失败不占 seen、也不锁死下一轮重试
      }
      if (!delivered) {return null} // 宿主把这条也拒了：不记 seen，下轮再试（有上限）
      seen.add(item.key)
      pending.delivered = true
      lastHostNoticeAt = now()
      return { kind: item.kind, title: item.title }
    }
    const prev = pendingHost
    pendingHost = null
    if (prev === null || prev.delivered) {return null} // 事故条送达过 → 状态栏收回就是完整的告知闭环
    const item = hostRecoveredNotification(prev, now())
    if (seen.has(item.key) || inFlight.has(item.key) || !hostNoticeAllowed()) {return null}
    // 恢复条走同一把在飞保护：同一恢复 key 的投递未结束前，并发 check 不再补发。
    inFlight.add(item.key)
    let delivered = false
    try {
      delivered = await deliver(item)
    } finally {
      inFlight.delete(item.key)
    }
    // 恢复条发不出去（宿主仍是坏的）就放弃这一条：pendingHost 已清，不做每轮重试——
    // 事故条本身已在 attempts 上限内试过，再堆无效调用没有意义。
    if (!delivered) {return null}
    seen.add(item.key)
    lastHostNoticeAt = now()
    return { kind: item.kind, title: item.title }
  }

  /**
   * @param {object|null|undefined} snapshot FleetSnapshot
   * @returns {Promise<Array<{ kind: string, title: string }>>} 本次实际发出的（供测试断言）
   */
  const check = async (snapshot) => {
    if (typeof notify !== 'function') {return []}
    await ensureLoaded()
    const sent = []
    // 宿主事故优先：它意味着下面这些任务数字本身都不可信，得先让人知道插件是瞎的。
    const hostSent = await checkHostIssue(snapshot)
    if (hostSent !== null) {sent.push(hostSent)}
    const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
    for (const task of tasks) {
      const item = notificationFor(task)
      if (item === null || seen.has(item.key)) {continue}
      seen.add(item.key) // 任务类维持 F-507 口径：先记账，失败不重推（防刷屏）
      if (await deliver(item)) {
        sent.push({ kind: item.kind, title: item.title })
      } else if (pendingHost !== null) {
        // 事故窗口里被宿主一起拒掉的任务告警：计数进恢复条，让用户知道漏了多少。
        pendingHost.suppressed += 1
      }
    }
    if (sent.length > 0) {await flush()}
    return sent
  }

  return {
    check,
    /** 去重表快照（测试辅助）。 */
    __seen: () => new Set(seen),
    __errors: () => errors,
    /** 进行中的宿主事故（测试/诊断辅助；无事故为 null）。 */
    __hostPending: () => (pendingHost === null ? null : { ...pendingHost })
  }
}
