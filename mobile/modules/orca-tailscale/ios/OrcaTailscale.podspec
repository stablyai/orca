Pod::Spec.new do |s|
  s.name = 'OrcaTailscale'
  s.version = '0.0.1'
  s.summary = 'App-scoped Tailscale transport for Orca Mobile'
  s.license = { :type => 'MIT' }
  s.author = 'Orca'
  s.homepage = 'https://orca.dev'
  s.source = { :git => 'https://github.com/stablyai/orca.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Security', 'CoreFoundation', 'SystemConfiguration'
  s.source_files = '*.{swift,h}'
  s.resources = 'notices/Tailscale.txt'
  s.pod_target_xcconfig = {
    'OTHER_LIBTOOLFLAGS' => '"$(DERIVED_FILE_DIR)/libOrcaTailnet.a"',
    'ENABLE_USER_SCRIPT_SANDBOXING' => 'NO'
  }
  s.script_phase = {
    :name => 'Build the embedded Tailscale node',
    :script => 'bash "$PODS_TARGET_SRCROOT/build.sh"',
    :execution_position => :before_compile,
    :input_files => ['$(PODS_TARGET_SRCROOT)/build.sh'] + Dir.glob(File.join(__dir__, '../go/*')).map { |path| "$(PODS_TARGET_SRCROOT)/../go/#{File.basename(path)}" },
    :output_files => ['$(DERIVED_FILE_DIR)/libOrcaTailnet.a']
  }
end
