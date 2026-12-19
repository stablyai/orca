export const MACOS_TCC_KEY_OVERRIDES = {
  'auto.hooks.useMacosTccPromptNotice.title': {
    es: '¿Ves avisos de “Quibo quiere acceder…”?',
    ja: '「Quibo がアクセスしようとしています…」という確認が表示されますか？',
    ko: '“Quibo에서 접근하려고 합니다…” 권한 요청이 표시되나요?',
    zh: '看到“Quibo 想要访问…”提示？'
  },
  'auto.hooks.useMacosTccPromptNotice.description': {
    es: 'Los mensajes de permisos de macOS pueden aparecer cuando un agente o una herramienta de terminal que se ejecuta en Quibo intenta acceder a archivos protegidos. Concede acceso total al disco en Ajustes para reducir estos avisos.',
    ja: 'Quibo で実行中のエージェントやターミナルツールが保護されたファイルにアクセスしようとすると、macOS の権限メッセージが表示されることがあります。これらの確認を減らすには、設定でフルディスクアクセスを許可してください。',
    ko: 'Quibo에서 실행 중인 에이전트나 터미널 도구가 보호된 파일에 접근하려고 하면 macOS 권한 메시지가 표시될 수 있습니다. 이러한 요청을 줄이려면 설정에서 전체 디스크 접근 권한을 허용하세요.',
    zh: '当 Quibo 中运行的智能体或终端工具尝试访问受保护的文件时，macOS 可能会显示权限信息。请在“设置”中授予“完全磁盘访问权限”，以减少此类提示'
  },
  'auto.components.settings.DeveloperPermissionsPane.7ca17b62c8': {
    es: 'macOS atribuye a Quibo el acceso de agentes y terminales. Concede acceso y reinicia Quibo para reducir los avisos al leer datos de otras apps.',
    ja: 'Agent やターミナルによるアクセスは、macOS では Quibo の操作として扱われます。権限を許可して Quibo を再起動すると、他のアプリのデータを読む際の確認を減らせます。',
    ko: 'macOS는 에이전트와 터미널의 접근을 Quibo의 접근으로 처리합니다. 다른 앱의 데이터를 읽을 때 확인 요청을 줄이려면 접근 권한을 부여하고 Quibo를 다시 시작하세요.',
    zh: 'macOS 将智能体和终端的访问归于 Quibo。授予访问权限并重启 Quibo，可减少读取其他应用数据时的提示。'
  },
  'auto.components.settings.DeveloperPermissionsPane.c566bca278': {
    ko: '전체 디스크 접근 권한',
    zh: '完全磁盘访问权限'
  }
}
