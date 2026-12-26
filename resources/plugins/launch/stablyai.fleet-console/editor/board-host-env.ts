/**
 * F-726 §2.3：宿主环境脱敏的纯函数段，从 editor/board.tsx 原样搬来——只给基线里私有的
 * MACHINE_TOKEN_RE / HOST_ENV_REDACTION 加了 `export`，判据、正则、注释一个字都没改。
 *
 * board.tsx 以 `export * from './board-host-env'` 把这 8 个符号原样送回它的导出面，
 * board.test.tsx 拿 HOST_ENV_NOISE / HOST_ENV_PATH_TOKENS 与 worker 侧逐字对拍的那条用例一字未改
 * （editor frame 与 worker 不能互相 import，判据一致性只能靠测试钉住）。
 * 这是**显示层的第二道闸**，worker 那道在 worker/observer/observer.mjs——两份实现必须一起改，
 * 防漂移的说明就写在 stripHostEnvNoise 的注释里，跟着搬过来了。
 */
/**
 * 机器令牌形状：小写 snake/kebab 单词，正是 observer 摘要里 kind 的写法（`tool_call`、
 * `agent_state`），也是工具名与终止原因机器码的写法。
 * 判定方向（D64）问的是**形状**而不是「我认不认识」——没登记过的小写单词一样按机器令牌处理，
 * 这是「漏一个 kind 就裸奔一个」那个白名单的反面。
 * 反例校验：`T-70`（大写）、`agent-T-70`（含大写）、`已启动`（中文）都不算令牌，不会被误杀。
 */
export const MACHINE_TOKEN_RE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/

/**
 * 宿主环境泄露行（D65）。这类行是适配器从宿主终端抓来的原始提示符/路径，既没有任务信息量，
 * 又把宿主的用户名、目录结构、是否提权长期挂在会一直开着的看板上。
 * **过滤是安全要求，不只是美观要求**，所以卡片与抽屉两个面都过滤（明细面只比卡片多露机器令牌，
 * 不多露泄露）。整行判据一律要求「整行就是它」或「以它开头」，避免误伤顺带提到路径的人话
 * （如「改完 src/main/foo.ts 的加载顺序」）；相对路径 `src/foo.ts` 到 D77 为止仍不做子串抹除，
 * 被遮的只有宿主绝对盘符路径这一种形态。真机样本见 board.test.tsx / observer.test.mjs。
 *
 * D71 收紧：T-117 那版的「盘符路径」只锚定**开头**，于是 `note: C:/Users/Admin/x 目录已清理` 这种
 * 合法人工注记被整行判丢，卡片侧 humanPhrase 直接空串——事件在看板上无声消失，连「这里被过滤了」
 * 都不留。现在要求**去掉 label 后整行只剩路径本身**；路径后面还跟着正文的按人话保留。
 * 提权窗口标题（`管理员：C:\Windows\System32\`）的正文就是路径，收紧后照样命中。
 *
 * D77 补「遮」这条第三路：整行判据不认行内空格，`C:\Program Files\…` 这类真机最常见的路径
 * 从收紧后的缝里原样上了看板。于是另立 `HOST_ENV_PATH_TOKENS`——只抹行内的盘符路径片段、
 * 换成占位，同行正文一个字都不许少。两张表的分工：整行就是路径 ⇒ 丢整行（HOST_ENV_NOISE）；
 * 路径是行内片段 ⇒ 遮片段留正文（HOST_ENV_PATH_TOKENS）。谁也不许越界到对方那边。
 */
/**
 * 导出只为让 board.test.tsx 能与 worker/observer 那份 HOST_ENV_NOISE 逐字对拍（D71-I）：
 * 两侧不能互相 import，判据一致性就靠测试钉死，运行期不新增任何跨 frame 依赖。
 */
export const HOST_ENV_NOISE: readonly { name: string; re: RegExp }[] = [
  // 真机 T-116：提权 cmd 的窗口标题「管理员：C:\Windows\System32\」被当成任务进展；
  // 英文版同族是「管理员: 命令提示符 - C:\Windows\System32」。标签后面必须带路径才算提示符行。
  {
    name: '提权标签 + 路径',
    re: /^(?:管理员|Administrator|命令提示符|Windows PowerShell)\s*[：:].*(?:[A-Za-z]:[\\/]|\\\\)/
  },
  // D71：盘符路径**独占整行**才算泄露（可带 label 前缀、尾随分隔符/空白）。
  // 裸路径行 C:\Users\x\y、D:/project/x 照挡；「D:/project/x 里改完了」是人话，不挡。
  { name: '盘符路径独占整行', re: /^(?:[^\s:：]{1,32}[：:]\s*)?[A-Za-z]:[\\/][^\s]*[/\\]?\s*$/ },
  // cmd / PowerShell 提示符：C:\Windows\System32> 、PS C:\Users\Admin>
  { name: '盘符提示符（以 > 收尾）', re: /^[^\n]*[A-Za-z]:[\\/][^\n]*>\s*$/ },
  // bash / zsh 提示符：user@host:~/dir$ 、root@host:/tmp#
  { name: 'user@host 提示符', re: /^[A-Za-z0-9._$-]+@[A-Za-z0-9._-]+[:\s][^\n]*[$#>]\s*$/ },
  // POSIX 绝对路径独占整行（≥2 段，不吃单个 `/` 或单词）。
  { name: 'POSIX 路径独占整行', re: /^\/(?:[A-Za-z0-9._~-]+\/?){2,}$/ },
  // UNC 路径独占整行。
  { name: 'UNC 路径独占整行', re: /^\\\\[A-Za-z0-9._$-]+(?:\\[^\s]*)+\\?$/ },
  // 裸提示符符元。
  { name: '裸提示符符元', re: /^[$#>%\]}\s]+$/ },
  // 唯一不看「整行」形态的一条：凭据一旦成串，行内其余内容都不值得为它冒挂出来的风险。
  // 收紧路径判据后有更多行进看板，这条是配套闸口——宁可挡错一行散文，也不许把明文令牌画上
  // 会长期挂在屏幕上、还会被截图进验收档案的看板。
  {
    name: '凭据形态',
    re: /(?:\bgh[pousr]_[A-Za-z0-9]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}|\bBearer\s+[A-Za-z0-9._~+/=-]{10,}|[?&]token=[^\s"'&]+)/i
  }
]

/**
 * D77：行内盘符路径片段的遮蔽判据——**不参与整行判定**，命中只把片段换成占位，同行正文照留。
 * 判据形状与分工见 worker/observer/observer.mjs 的同名表注释（两侧必须逐字一致，由
 * board.test.tsx 的 D77 对拍用例钉住）：盘符必须是单字母且前面不接字母/数字/`:`/`.`/`/`/`-`
 * （挡 `https:`、`12:` 这类冒号），段内允许空格但只有后面还能接分隔符时才允许（于是
 * `…\node.exe 跑的` 遮到 `node.exe` 为止），段内字符排除空白、分隔符、Windows 非法字符
 * 与行尾常见标点，免得抹掉紧跟路径的那半句话。带 `g` 供替换使用，禁止拿去 `.test()`。
 */
export const HOST_ENV_PATH_TOKENS: readonly { name: string; re: RegExp }[] = [
  {
    name: '行内盘符路径片段',
    re: /(?<![A-Za-z0-9:./\\-])[A-Za-z]:[\\/]+(?:(?:[^\s\\/:*?"'<>|(),;，。；、！？：（）`]|\([^()\s]*\))+(?: +(?:[^\s\\/:*?"'<>|(),;，。；、！？：（）`]|\([^()\s]*\))+)*[\\/]+)*(?:[^\s\\/:*?"'<>|(),;，。；、！？：（）`]|\([^()\s]*\))*/g
  }
]

/** 明细面把泄露行替换成的占位：让人看见「这里被过滤了」，而不是以为没有内容。 */
export const HOST_ENV_REDACTION = '（宿主环境行已隐藏）'

/** 行内遮蔽的占位（与 worker 侧同一个串，逐字对拍）。 */
export const HOST_ENV_PATH_REDACTION = '（路径已隐藏）'

/** 整行是否是宿主环境泄露（判据表见 HOST_ENV_NOISE；导出理由同上）。 */
export function isHostEnvNoiseLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed !== '' && HOST_ENV_NOISE.some((criterion) => criterion.re.test(trimmed))
}

/** 抹掉一行里的宿主绝对盘符路径片段（D77）；非路径正文一字不动。 */
export function maskHostEnvPaths(line: string): string {
  let masked = line
  for (const token of HOST_ENV_PATH_TOKENS) {
    masked = masked.replace(token.re, HOST_ENV_PATH_REDACTION)
  }
  return masked
}

/**
 * 逐行剔除宿主环境泄露行，剩下的行再过行内盘符遮蔽（D77）；全被剔掉时返回空串，
 * 调用方按「没有可显示内容」处理。
 * 与 worker/observer/observer.mjs 的 stripHostEnvNoise 同判据。两处必须一起改：
 * editor frame 不能 import worker 模块（见文件头模块解析约束），shared/ 契约文件又不动，
 * 所以是刻意的双份实现——worker 是第一道，显示层是不可信输入的第二道。
 * 导出只为让 board.test.tsx 拿同一批样行与 worker 侧对拍遮蔽结果（D77）。
 */
export function stripHostEnvNoise(text: string): string {
  return text
    .split('\n')
    .filter((line) => !isHostEnvNoiseLine(line))
    .map(maskHostEnvPaths)
    .join('\n')
    .trim()
}
