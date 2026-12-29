// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "OrcaComputerUseMacOS",
    platforms: [
        // Keep equal to MACOS_DEPLOYMENT_TARGET, the helper's LSMinimumSystemVersion (#20418).
        .macOS("13.4")
    ],
    products: [
        .library(
            name: "OrcaComputerUseMacOSCore",
            targets: ["OrcaComputerUseMacOSCore"]
        ),
        .executable(
            name: "orca-computer-use-macos",
            targets: ["OrcaComputerUseMacOS"]
        ),
        .executable(
            name: "orca-privileged-cua",
            targets: ["OrcaPrivilegedCUA"]
        )
    ],
    targets: [
        .target(
            name: "OrcaComputerUseMacOSCore",
            path: "Sources/OrcaComputerUseMacOSCore"
        ),
        .executableTarget(
            name: "OrcaComputerUseMacOS",
            dependencies: ["OrcaComputerUseMacOSCore"],
            path: "Sources/OrcaComputerUseMacOS"
        ),
        .executableTarget(
            name: "OrcaPrivilegedCUA",
            dependencies: ["OrcaComputerUseMacOSCore"],
            path: "Sources/OrcaPrivilegedCUA"
        ),
        .testTarget(
            name: "OrcaComputerUseMacOSTests",
            dependencies: ["OrcaComputerUseMacOSCore", "AdmissionProbe"],
            path: "Tests/OrcaComputerUseMacOSTests",
            resources: [.copy("PrivilegedCUAVectors.json")]
        ),
        .executableTarget(
            name: "AdmissionProbe",
            dependencies: ["OrcaComputerUseMacOSCore"],
            path: "Tests/AdmissionProbe"
        )
    ]
)
