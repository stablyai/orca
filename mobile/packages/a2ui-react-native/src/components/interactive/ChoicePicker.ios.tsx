import { ChoicePickerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Host, Picker, Text as SwiftText } from "@expo/ui/swift-ui";
import { pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { Text, useColorScheme, View } from "react-native";

import { createReactComponent } from "../../adapter";

type ChoiceOption = {
  label: string;
  value: string;
};

function normalizeOptions(options: unknown): ChoiceOption[] {
  return Array.isArray(options)
    ? options.filter(
        (option): option is ChoiceOption =>
          option !== null &&
          typeof option === "object" &&
          typeof (option as ChoiceOption).label === "string" &&
          typeof (option as ChoiceOption).value === "string",
      )
    : [];
}

function selectedValue(value: unknown): string | null {
  return Array.isArray(value) && typeof value[0] === "string" ? value[0] : null;
}

export const ChoicePicker = createReactComponent(
  ChoicePickerApi,
  ({ props }) => {
    const colorScheme = useColorScheme();
    const options = normalizeOptions(props.options);
    const selection = selectedValue(props.value);
    const validationMessage = props.validationErrors?.[0];

    const handleSelectionChange = (nextSelection: string | null) => {
      if (nextSelection) {
        props.setValue([nextSelection]);
      }
    };

    return (
      <View className="m-a2ui-leaf w-full gap-1">
        <Host
          colorScheme={colorScheme === "dark" ? "dark" : "light"}
          matchContents={{ vertical: true }}
        >
          <Picker
            label={props.label}
            selection={selection}
            onSelectionChange={handleSelectionChange}
            modifiers={[pickerStyle("menu")]}
          >
            {options.map((option) => (
              <SwiftText key={option.value} modifiers={[tag(option.value)]}>
                {option.label}
              </SwiftText>
            ))}
          </Picker>
        </Host>
        {validationMessage ? (
          <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
            {validationMessage}
          </Text>
        ) : null}
      </View>
    );
  },
);
