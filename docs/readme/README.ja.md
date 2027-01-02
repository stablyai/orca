<h1 align="center">
  <a href="https://orca.dev"><img src="../../resources/build/icon.png" alt="Orca" width="64" valign="middle" /></a> Orca
</h1>

<p align="center">
  <a href="https://github.com/stablyai/orca"><img src="https://img.shields.io/github/stars/stablyai/orca?style=flat&amp;label=%E2%98%85&amp;color=08C" alt="GitHub スター数" /></a>
  <a href="https://github.com/stablyai/orca/releases"><img src="../assets/readme-downloads.svg" alt="全リリースの合計ダウンロード数" /></a>
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="ライセンス: MIT" />
  <a href="https://discord.gg/fzjDKHxv8Q"><img src="https://img.shields.io/badge/Discord-5865F2?logo=discord&logoColor=white" alt="Orca の Discord に参加" /></a>
  <a href="https://x.com/orca_build"><img src="https://img.shields.io/badge/X-000000?logo=x&logoColor=white" alt="X で Orca をフォロー" /></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat-square" alt="対応プラットフォーム: macOS、Windows、Linux" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">ADE の中で動く Bot</h2>

<p align="center">
  オープンソース。Claude Code や Codex、ローカルやリモートのマシン、使い慣れたツールまで、すべて自分のものを使えます。Slack やスマートフォンから頼めて、あなたが必要になればタブひとつで戻れます。
</p>

<h3 align="center"><a href="https://orca.dev/download"><ins>Orca をダウンロード</ins></a> &nbsp;·&nbsp; <a href="https://orca.dev/bots"><ins>Bot を見る →</ins></a></h3>

<p align="center">
  <img src="../assets/readme-hero.jpg" alt="Bot、エージェントのチャット、Diff と変更ファイルを表示した Orca デスクトップアプリと、同じ修正についての Bot チャットを手前に表示した Orca モバイルアプリ" width="960" />
</p>

## 機能

<table>
<tr>
<td width="50%" valign="middle">

### Orca Bots

Slack、Linear、GitHub で Bot にバグ修正を頼めば、戻るころにはテスト済みの PR が用意されています。動くのはあなた自身の Claude Code や Codex です。Orca で作業を開けば、レビューも、途中から手を入れることもできます。

[概要](https://orca.dev/bots) · [セキュリティ](https://orca.dev/docs/bots/security) · [ドキュメント →](https://orca.dev/docs/bots)

</td>
<td width="50%">
  <a href="https://orca.dev/bots"><picture><source srcset="../assets/readme-features/bots.webp" type="image/webp"><img src="../assets/readme-features/bots.poster.jpg" alt="2 つのワーカーでチェックアウトのバグを修正し、PR をリンクして、質問へのあなたの回答を待っている Orca の Bot" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### チャットでもターミナルでも

どのエージェントもチャット UI で実行でき、ターミナルから CLI を直接使うこともできます。どちらに切り替えても、それまでの文脈を保ったまま同じ会話を続けられます。

[ドキュメント →](https://orca.dev/docs/agents/native-chat)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/agents/native-chat"><picture><source srcset="../assets/readme-features/chat-or-terminal.webp" type="image/webp"><img src="../assets/readme-features/chat-or-terminal.poster.jpg" alt="同じエージェントとの会話をチャット UI とターミナルに並べて表示した画面" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### エージェントのオーケストレーション

大きなタスクを 1 つのエージェントに任せましょう。作業を分割し、ワーカーエージェントをそれぞれ専用のワークスペースで起動して、結果をまとめて届けます。

[ドキュメント →](https://orca.dev/docs/cli/orchestration)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/cli/orchestration"><picture><source srcset="../assets/readme-features/orchestration.webp" type="image/webp"><img src="../assets/readme-features/orchestration.poster.jpg" alt="コーディネーターエージェントが 2 つのワーカーエージェントにタスクを割り振り、結果を報告する様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### どこでも実行

リモート Orca サーバーとペアリングしたり、任意の SSH ホストで作業したり、ワークツリー専用のクラウド VM を使ったりできます。ノート PC がスリープしても、エージェントは動き続けます。

[ドキュメント →](https://orca.dev/docs/ways-to-run)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/ways-to-run"><picture><source srcset="../assets/readme-features/remote.webp" type="image/webp"><img src="../assets/readme-features/remote.poster.jpg" alt="新しいワークツリーを実行するマシンを、このコンピュータ、SSH ホスト、ワークスペース専用の環境から選ぶ様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### モバイルアプリ

Orca をモバイルアプリとペアリングすると、エージェントがあなたの対応を必要としたときに通知が届き、チャットで返信できます。席を離れていても、どのマシンの作業もそのまま進められます。

[iOS App Store](https://apps.apple.com/us/app/orca-ide/id6766130217) · [Google Play](https://play.google.com/store/apps/details?id=dev.orca.app) · [Android APK](https://orca.dev/download/android) · [ドキュメント →](https://orca.dev/docs/mobile)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/mobile"><picture><source srcset="../assets/readme-features/mobile-companion.webp" type="image/webp"><img src="../assets/readme-features/mobile-companion.poster.jpg" alt="Claude が入力を待っているという通知を Orca モバイルアプリで受け取り、セッションを開いて返信し、エージェントが PR を作成する様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### AI の出力をレビュー

差分をレビューし、変更された行を指定してメモを残し、その箇所に絞ったフィードバックをエージェントに返せます。

[ドキュメント →](https://orca.dev/docs/review/annotate-ai-diff)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/annotate-ai-diff"><picture><source srcset="../assets/readme-features/annotate-ai-diffs.webp" type="image/webp"><img src="../assets/readme-features/annotate-ai-diffs.poster.jpg" alt="差分の変更行に付けたメモをエージェントに送り返す様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Git 連携

差分からコミットメッセージと PR の下書きを作成し、失敗したチェックや PR のレビューコメントをエージェントに送って修正させられます。

[ドキュメント →](https://orca.dev/docs/review/commit-push)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/commit-push"><picture><source srcset="../assets/readme-features/git-integration.webp" type="image/webp"><img src="../assets/readme-features/git-integration.poster.jpg" alt="コミットと PR の下書きを作成し、レビューコメントをエージェントに送り返す様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 並列ワークツリー

タスクをすばやく分けて隔離された環境に割り当てれば、複数のエージェントが互いに干渉せずに並行して作業できます。

[ドキュメント →](https://orca.dev/docs/model/worktrees)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/model/worktrees"><picture><source srcset="../assets/readme-features/parallel-worktrees.webp" type="image/webp"><img src="../assets/readme-features/parallel-worktrees.poster.jpg" alt="実行中のほかのワークツリーの隣に、専用のエージェントを持つ新しいワークツリーを作成する様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### デザインモード

Orca のブラウザで要素をクリックすると、その HTML、スタイル、セレクターをコピーできます。あとはエージェントのチャットに貼り付けるだけです。

[ドキュメント →](https://orca.dev/docs/browser/design-mode)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/browser/design-mode"><picture><source srcset="../assets/readme-features/design-mode.webp" type="image/webp"><img src="../assets/readme-features/design-mode.poster.jpg" alt="Orca のブラウザでボタンを選び、エージェントのチャットに送る様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### GitHub、Linear、Jira をネイティブに

GitHub、Linear、Jira のタスクを 1 か所で確認し、実装に取りかかるときはタスクごとにワークスペースを作成できます。

[Linear のドキュメント →](https://orca.dev/docs/review/linear) · [Jira のドキュメント →](https://orca.dev/docs/review/jira)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/linear"><picture><source srcset="../assets/readme-features/github-linear-tasks.webp" type="image/webp"><img src="../assets/readme-features/github-linear-tasks.poster.jpg" alt="Orca に表示された GitHub と Linear の Issue と、Linear の Issue から作成したワークスペース" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orca CLI

Orca でできることは、エージェントにもすべてできます。ワークツリーの作成、ワーカーの起動、ブラウザやデスクトップアプリの操作、オートメーションのスケジュール設定まで、すべてコマンドラインから行えます。

[ドキュメント →](https://orca.dev/docs/cli/overview)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/cli/overview"><picture><source srcset="../assets/readme-features/orca-cli.webp" type="image/webp"><img src="../assets/readme-features/orca-cli.poster.jpg" alt="エージェントが orca worktree create を実行し、新しいワークツリーでワーカーを起動する様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### プラグイン

コミュニティが作ったテーマ、エディター、言語、パネルをワンクリックでインストールできます。

[プラグインを見る →](https://orca.dev/plugins)

</td>
<td width="50%">
  <a href="https://orca.dev/plugins"><picture><source srcset="../assets/readme-features/plugins.webp" type="image/webp"><img src="../assets/readme-features/plugins.poster.jpg" alt="プラグインカタログから Orca Midnight テーマをインストールする様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 何でも分割

エージェント、ターミナル、ブラウザ、差分を、タスクに合わせて分割したペインに並べられます。

[ドキュメント →](https://orca.dev/docs/model/tabs-panes-splits)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/model/tabs-panes-splits"><picture><source srcset="../assets/readme-features/split-anything.webp" type="image/webp"><img src="../assets/readme-features/split-anything.poster.jpg" alt="タブをドラッグして、エージェント、ブラウザ、ターミナル、差分を分割ペインに並べる様子" width="100%" /></picture></a>
</td>
</tr>
</table>

**さらに同梱:**

- **[Bot のスケジュールとトリガー](https://orca.dev/docs/bots#put-it-on-a-schedule)**：平日の 9 時に、または PR のオープン、チェックの失敗、Webhook の発火をきっかけに Bot を実行できます。
- **[Markdown で書かれた Bot のメモリ](https://orca.dev/docs/bots/security#what-you-can-review)**：Bot の人格とメモリはプレーンな Markdown ファイル（`SOUL.md`、`MEMORY.md`）なので、そのまま読んで編集できます。
- **[ファイルをエージェントへドラッグ](https://orca.dev/docs/editing/file-explorer)**：エクスプローラーのファイルやデスクトップの画像を、エージェントのプロンプトに直接ドラッグできます。
- **[すべてを検索](https://orca.dev/docs/model/quick-open)**：1 つのショートカットで、リポジトリやホストを問わず、任意のワークスペースやタブに移動できます。
- **[リッチプレビュー](https://orca.dev/docs/editing/viewers)**：画像、PDF、Markdown を、それを作ったエージェントと同じワークスペースに並べて開けます。
- **[モバイルエミュレータ](https://orca.dev/docs/cli/overview#mobile-emulator)**：iOS シミュレータや Android エミュレータをエージェントの隣で実行し、エージェント自身にタップや入力をさせて、作ったものを確認させられます。
- **[音声入力](https://orca.dev/docs/settings#voice)**：ショートカットを押して話すだけ。話した内容を Orca がエージェントのプロンプトやターミナルに入力します。
- **[使用量とアカウント](https://orca.dev/docs/agents/usage-tracking)**：エージェントの利用枠をどれだけ消費したか、いつリセットされるかを確認でき、ログアウトせずにアカウントを切り替えられます。
- **[オートメーション](https://orca.dev/docs/cli/automations)**：どのリポジトリでもプロンプトの実行をスケジュールできます。毎晩の依存関係の更新、毎週のトリアージ、不安定なテストの洗い出しなどに使えます。
- **[コンピュータ操作](https://orca.dev/docs/cli/computer-use)**：CLI や API がないときは、エージェントがデスクトップアプリや外部ブラウザの画面を見て操作できます。
- **その他、まだまだたくさん**：毎日リリースしているので、このリストは常に追いついていません。本当の機能一覧は[チェンジログ](https://github.com/stablyai/orca/releases)です。

---

## 対応するエージェント

**あらゆる CLI エージェント**で動作します — ターミナルで動くものなら、Orca でも動きます。

<p>
  <a href="https://docs.anthropic.com/claude/docs/claude-code"><kbd><img src="../assets/claude-logo.svg" alt="Claude Code logo" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" alt="Codex logo" width="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=x.ai&sz=64" alt="Grok logo" width="16" valign="middle" /> Grok</kbd></a> &nbsp;
  <a href="https://github.com/perplexityai/perplexity"><kbd><img src="https://www.google.com/s2/favicons?domain=perplexity.ai&sz=64" alt="Perplexity logo" width="16" valign="middle" /> Perplexity</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=cursor.com&sz=64" alt="Cursor logo" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" alt="GitHub Copilot logo" width="16" valign="middle" /> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="../../src/shared/agent-icons/muse.png" alt="Muse logo" width="16" valign="middle" /> Muse</kbd></a> &nbsp;
  <a href="https://deepseek-harness.github.io/deepseek-harness/"><kbd><img src="../../src/shared/agent-icons/dsh.png" alt="DeepSeek Harness logo" width="16" valign="middle" /> DeepSeek Harness</kbd></a> &nbsp;
  <a href="https://zcode.z.ai/en/docs"><kbd><img src="../../src/shared/agent-icons/zcode.png" alt="ZCode logo" width="16" valign="middle" /> ZCode</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=opencode.ai&sz=64" alt="OpenCode logo" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="https://www.google.com/s2/favicons?domain=mimo.xiaomi.com&sz=64" alt="MiMo Code logo" width="16" valign="middle" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://agent.minimax.io/download"><kbd><img src="../../src/shared/agent-icons/minimax-code.png" alt="MiniMax Code logo" width="16" valign="middle" /> MiniMax Code</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="https://www.google.com/s2/favicons?domain=ampcode.com&sz=64" alt="Amp logo" width="16" valign="middle" /> Amp</kbd></a> &nbsp;
  <a href="https://openclaude.gitlawb.com/"><kbd><img src="../../resources/openclaude-logo.png" alt="OpenClaude logo" width="16" valign="middle" /> OpenClaude</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="https://www.google.com/s2/favicons?domain=antigravity.google&sz=64" alt="Antigravity logo" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://pi.dev"><kbd><img src="https://pi.dev/favicon.svg" alt="Pi logo" width="16" valign="middle" /> Pi</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="https://omp.sh/favicon.svg" alt="oh-my-pi logo" width="16" valign="middle" /> oh-my-pi</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/"><kbd><img src="https://www.google.com/s2/favicons?domain=nousresearch.com&sz=64" alt="Hermes Agent logo" width="16" valign="middle" /> Hermes Agent</kbd></a> &nbsp;
  <a href="https://devin.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=devin.ai&sz=64" alt="Devin logo" width="16" valign="middle" /> Devin</kbd></a> &nbsp;
  <a href="https://goose-docs.ai/docs/quickstart/"><kbd><img src="https://www.google.com/s2/favicons?domain=goose-docs.ai&sz=64" alt="Goose logo" width="16" valign="middle" /> Goose</kbd></a> &nbsp;
  <a href="https://docs.augmentcode.com/cli/overview"><kbd><img src="https://www.google.com/s2/favicons?domain=augmentcode.com&sz=64" alt="Auggie logo" width="16" valign="middle" /> Auggie</kbd></a> &nbsp;
  <a href="https://github.com/autohandai/code-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=autohand.ai&sz=64" alt="Autohand Code logo" width="16" valign="middle" /> Autohand Code</kbd></a> &nbsp;
  <a href="https://github.com/charmbracelet/crush"><kbd><img src="https://www.google.com/s2/favicons?domain=charm.sh&sz=64" alt="Charm logo" width="16" valign="middle" /> Charm</kbd></a> &nbsp;
  <a href="https://docs.cline.bot/cline-cli/overview"><kbd><img src="https://www.google.com/s2/favicons?domain=cline.bot&sz=64" alt="Cline logo" width="16" valign="middle" /> Cline</kbd></a> &nbsp;
  <a href="https://www.codebuddy.ai/cli"><kbd><img src="../../src/shared/agent-icons/codebuddy.png" alt="CodeBuddy logo" width="16" valign="middle" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.codebuff.com/docs/help/quick-start"><kbd><img src="https://www.google.com/s2/favicons?domain=codebuff.com&sz=64" alt="Codebuff logo" width="16" valign="middle" /> Codebuff</kbd></a> &nbsp;
  <a href="https://freebuff.com"><kbd><img src="../../src/shared/agent-icons/freebuff.png" alt="Freebuff logo" width="16" valign="middle" /> Freebuff</kbd></a> &nbsp;
  <a href="https://commandcode.ai/docs/quickstart"><kbd><img src="https://www.google.com/s2/favicons?domain=commandcode.ai&sz=64" alt="Command Code logo" width="16" valign="middle" /> Command Code</kbd></a> &nbsp;
  <a href="https://docs.continue.dev/cli/quickstart"><kbd><img src="https://www.google.com/s2/favicons?domain=continue.dev&sz=64" alt="Continue logo" width="16" valign="middle" /> Continue</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="../assets/droid-logo.svg" alt="Droid logo" width="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <a href="https://kilo.ai/docs/cli"><kbd><img src="https://raw.githubusercontent.com/Kilo-Org/kilocode/main/packages/kilo-vscode/assets/icons/kilo-light.svg" alt="Kilocode logo" width="16" valign="middle" /> Kilocode</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html"><kbd><img src="https://www.google.com/s2/favicons?domain=moonshot.cn&sz=64" alt="Kimi logo" width="16" valign="middle" /> Kimi</kbd></a> &nbsp;
  <a href="https://kiro.dev/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=kiro.dev&sz=64" alt="Kiro logo" width="16" valign="middle" /> Kiro</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="https://www.google.com/s2/favicons?domain=mistral.ai&sz=64" alt="Mistral Vibe logo" width="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://docs.qoder.com/cli/overview"><kbd><img src="../../src/shared/agent-icons/qoder.png" alt="Qoder logo" width="16" valign="middle" /> Qoder</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="https://www.google.com/s2/favicons?domain=qwenlm.github.io&sz=64" alt="Qwen Code logo" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/"><kbd><img src="https://www.google.com/s2/favicons?domain=atlassian.com&sz=64" alt="Rovo Dev logo" width="16" valign="middle" /> Rovo Dev</kbd></a> &nbsp;
  <a href="https://github.com/PrimeIntellect-ai/prime-agent"><kbd><img src="../../src/shared/agent-icons/prime-agent.png" alt="Prime Agent logo" width="16" valign="middle" /> Prime Agent</kbd></a> &nbsp;
  <a href="https://github.com/AntigmaLabs/ante-preview"><kbd><img src="../../src/shared/agent-icons/ante.png" alt="Ante logo" width="16" valign="middle" /> Ante</kbd></a> &nbsp;
  <a href="https://aider.chat/docs/"><kbd><img src="https://www.google.com/s2/favicons?domain=aider.chat&sz=64" alt="Aider logo" width="16" valign="middle" /> Aider</kbd></a> &nbsp;
  <a href="https://github.com/esengine/DeepSeek-Reasonix"><kbd><img src="../../src/shared/agent-icons/reasonix.png" alt="Reasonix logo" width="16" valign="middle" /> Reasonix</kbd></a> &nbsp;
  <a href="https://github.com/openclaw/openclaw"><kbd><img src="../../src/shared/agent-icons/openclaw.png" alt="OpenClaw logo" width="16" valign="middle" /> OpenClaw</kbd></a> &nbsp;
  <a href="https://docs.trae.cn/cli_get-started-with-trae-cli"><kbd><img src="../../src/shared/agent-icons/trae.png" alt="Trae logo" width="16" valign="middle" /> Trae</kbd></a> &nbsp;
  <kbd>+ その他すべての CLI エージェント</kbd>
</p>

---

## インストール

### デスクトップ — macOS, Windows, Linux

- **[orca.dev からダウンロード](https://orca.dev/download)**
- またはビルドを直接入手: [macOS Apple Silicon](https://github.com/stablyai/orca/releases/latest/download/orca-macos-arm64.dmg) · [macOS Intel](https://github.com/stablyai/orca/releases/latest/download/orca-macos-x64.dmg) · [Windows (.exe)](https://github.com/stablyai/orca/releases/latest/download/orca-windows-setup.exe) · [Linux AppImage](https://github.com/stablyai/orca/releases/latest/download/orca-linux.AppImage) · [すべてのビルド](https://github.com/stablyai/orca/releases/latest)

_パッケージマネージャーからもインストールできます:_

```bash
# macOS (Homebrew)
# 必ず完全な名前を使ってください。単なる `orca` は無関係な Plotly の cask です。
brew install --cask stablyai/orca/orca
# 既存のインストールをアップグレード
brew upgrade --cask stablyai/orca/orca
# リリース候補版（安定版の cask と競合するため、先に安定版をアンインストールしてください）
brew install --cask stablyai/orca/orca@rc

# Arch Linux (AUR) — ソースからビルドする場合は stably-orca-git
yay -S stably-orca-bin
```

### モバイルアプリ — iOS, Android

デスクトップアプリとペアリングして、スマートフォンからエージェントを監視・操作できます。

- **iOS:** [App Store からダウンロード](https://apps.apple.com/us/app/orca-ide/id6766130217)
- **Android:** [Google Play](https://play.google.com/store/apps/details?id=dev.orca.app) · [APK をダウンロード](https://orca.dev/download/android) · [インストールガイド](https://orca.dev/docs/android-apk)

---

## コミュニティとサポート

- **Discord:** **[Discord](https://discord.gg/fzjDKHxv8Q)** のコミュニティに参加してください。
- **Twitter / X:** アップデートやお知らせは **[@orca_build](https://x.com/orca_build)** をフォローしてください。
- **WeChat:** [WeChat の Orca コミュニティに参加](https://orca.dev/wechat)できます。グループが満員の場合は、24 時間後にもう一度ご確認ください。
- **フィードバックとアイデア:** 私たちは高速にリリースしています。足りない機能がありますか？[機能リクエストを送信](https://github.com/stablyai/orca/issues)してください。
- **プライバシー:** Orca が収集する匿名の利用データとオプトアウトの方法については、[プライバシーとテレメトリーのドキュメント](https://orca.dev/docs/telemetry)をご覧ください。
- **応援する:** 毎日のリリースを追うために、このリポジトリに[スター](https://github.com/stablyai/orca)を付けてください。

---

## 開発について

貢献したい、またはローカルで実行したいですか？ [CONTRIBUTING.md](../../.github/CONTRIBUTING.md) ガイドをご覧ください。コードの構成は [ARCHITECTURE.md](../ARCHITECTURE.md) にまとめています。

<a href="https://github.com/stablyai/orca/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=stablyai/orca&max=500&columns=30" alt="Orca のコントリビューター" />
</a>

<p align="center">
  <img src="../assets/star-history.png" alt="stablyai/orca の GitHub スター数の推移" width="880" />
</p>

## 署名付きビルド

Windows のコード署名は [SignPath.io](https://signpath.io) の提供・支援によるもので、証明書は [SignPath Foundation](https://signpath.org) が提供しています。

## ライセンス

Orca は [MIT License](../../LICENSE) の下で無料かつオープンソースです。
